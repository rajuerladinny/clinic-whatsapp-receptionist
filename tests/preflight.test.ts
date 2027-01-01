import { describe, expect, it } from "vitest";
import { addStaff, setPassword } from "../src/auth.js";
import { deletionPage, policyFacts, privacyPage } from "../src/privacy.js";
import { handleEvent } from "../src/handler.js";
import { type PreflightEnv, checkSignIns, checkServer, checkSettings, checkWhatsApp, runPreflight } from "../src/preflight.js";
import { recentMessages } from "../src/db.js";
import { parseWebhook } from "../src/whatsapp.js";
import { exampleClinic, setup, textEvent } from "./helpers.js";

const env: PreflightEnv = {
  publicBaseUrl: "https://clinic.example.org",
  whatsappToken: "tok",
  whatsappAppSecret: "secret",
  whatsappVerifyToken: "a-long-random-word",
  whatsappApiBase: "https://graph.example/v24.0",
  anthropicApiKey: "key",
  sarvamApiKey: "sarvam-key",
  backupS3Url: "https://account.r2.cloudflarestorage.com/clinic-backups",
  backupS3AccessKeyId: "key-id",
  backupS3SecretAccessKey: "secret",
  backupEncryptionKey: "a".repeat(64),
  aiModel: "claude-haiku-5-5",
  demoMode: false, operatorName: "Sample operator", privacyEmail: "operator@example.com",
  hostingProvider: "Render", backupKeep: 7, offsiteRetentionDays: 30,
};

const realClinic = () => exampleClinic({
  name: "Gupta Skin Clinic", phoneNumberId: "123456789012345", businessAccountId: "987654321",
  dashboardKey: "f3a9c1d27b6e4a0f8c2d5e7b9a1c3d4e",
  reviews: { link: "https://g.page/r/CaBcDeFgHiJkEBM/review", delayHours: 2, sendFromHour: 9, sendUntilHour: 20, repeatAfterDays: 180 },
});

const template = (name: string, body: string, quickReplies = 0, status = "APPROVED") => ({
  name, status, language: "en",
  components: [
    { type: "BODY", text: body },
    ...(quickReplies ? [{ type: "BUTTONS", buttons: Array.from({ length: quickReplies }, () => ({ type: "QUICK_REPLY", text: "x" })) }] : []),
  ],
});

/** Meta's Authentication template: a fixed body and a Copy code button. */
const codeTemplate = (category = "AUTHENTICATION", button = "OTP") => ({
  name: "staff_login_code", status: "APPROVED", language: "en", category,
  components: [
    { type: "BODY", text: "*{{1}}* is your verification code. For your security, do not share this code." },
    { type: "FOOTER", text: "This code expires in 10 minutes." },
    { type: "BUTTONS", buttons: [{ type: button, otp_type: "COPY_CODE", text: "Copy code" }] },
  ],
});

const goodTemplates = [
  template("appointment_reminder", "Namaste {{1}}, appointment at {{2}} on {{3}}.", 2),
  template("staff_alert", "Patient {{1}} needs the clinic team: {{2}}. Open the chat: {{3}}"),
  template("daily_summary", "{{1}} {{2}} {{3}} {{4}} {{5}} {{6}} {{7}} {{8}}"),
  template("follow_up_reminder", "Namaste {{1}}, your {{2}} at {{3}} is due. Would you like to book a time?", 2),
  template("review_request", "Namaste {{1}}, thank you for visiting {{2}}. Please share your experience on Google: {{3}}"),
  codeTemplate(),
];

/** A fake Meta Graph API and a fake deployed server. */
function fakeFetch(opts: { templates?: unknown[]; subscribed?: boolean; phoneOk?: boolean; live?: boolean; verify?: string; demo?: boolean; scheduler?: boolean; stale?: boolean } = {}) {
  const calls: string[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const f = (async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/123456789012345?")) {
      return opts.phoneOk === false
        ? json({ error: { message: "Invalid OAuth access token" } }, 401)
        : json({ display_phone_number: "+91 98000 11111", verified_name: "Gupta Skin Clinic", quality_rating: "GREEN" });
    }
    if (url.endsWith("/987654321/subscribed_apps")) return json({ data: opts.subscribed === false ? [] : [{ id: "app" }] });
    if (url.includes("/987654321/message_templates")) return json({ data: opts.templates ?? goodTemplates });
    if (url.endsWith("/health")) return json({ ok: true, whatsapp: opts.live === false ? "disabled" : "configured",
      standby: false, demo: opts.demo ?? false, scheduler: opts.scheduler ?? true });
    if (url.endsWith("/privacy") || url.endsWith("/data-deletion")) {
      const page = url.endsWith("/privacy") ? privacyPage : deletionPage;
      return new Response(page(policyFacts(opts.stale ? { ...env, backupKeep: 5 } : env)), { headers: { "content-type": "text/html" } });
    }
    if (url.includes("/webhook?")) {
      const u = new URL(url);
      const ok = u.searchParams.get("hub.verify_token") === (opts.verify ?? env.whatsappVerifyToken);
      return new Response(ok ? u.searchParams.get("hub.challenge") : "", { status: ok ? 200 : 403 });
    }
    return json({}, 404);
  }) as typeof fetch;
  return { fetch: f, calls };
}

const deps = (f: ReturnType<typeof fakeFetch>, modelOk = true) => ({
  fetch: f.fetch,
  checkModel: async () => { if (!modelOk) throw new Error("model not found"); },
});

describe("preflight settings", () => {
  it("flags demo settings, the sample dashboard key and the demo clinic", () => {
    const r = checkSettings({ ...env, publicBaseUrl: "http://localhost:3000", whatsappToken: "", whatsappVerifyToken: "change-me", demoMode: true }, exampleClinic());
    const failed = r.filter((x) => x.level === "fail").map((x) => x.name);
    expect(failed).toEqual(expect.arrayContaining(["PUBLIC_BASE_URL", "WHATSAPP_TOKEN", "WHATSAPP_VERIFY_TOKEN", "Dashboard key"]));
    expect(failed).toEqual(expect.arrayContaining(["DEMO_MODE", "Clinic details"]));
  });

  it("requires a completed owner account, independently of pending invitations", () => {
    const { clinic, db } = setup();
    const status = () => checkSignIns(db, clinic.id).level;
    expect(status()).toBe("fail");
    const owner = addStaff(db, clinic.id, { phone: "919811111111", role: "owner", name: "Demo owner" });
    if (!owner.ok) throw new Error(owner.error);
    expect(status()).toBe("fail");
    setPassword(db, owner.user, "fictional-setup-only");
    expect(status()).toBe("ok");
    addStaff(db, clinic.id, { phone: "919822222222", role: "staff", name: "Demo staff" });
    expect(status()).toBe("warn");
  });

  it("blocks standby, missing operator details and unverified retention", () => {
    const checks = checkSettings({ ...env, standby: true, hostingProvider: "", offsiteRetentionDays: 0 }, realClinic());
    expect(checks.filter(c => c.level === "fail").map(c => c.name)).toEqual(["STANDBY_MODE", "Privacy settings", "Off-site retention"]);
  });

  it("checks the deployed demo, scheduler and both policy pages", async () => {
    for (const opts of [{ demo: true }, { scheduler: false }]) {
      const results = await checkServer(deps(fakeFetch(opts)), env);
      expect(results.find(r => r.name === "Server /health")?.level).toBe("fail");
    }
    const stale = await checkServer(deps(fakeFetch({ stale: true })), env);
    expect(stale.filter(r => r.level === "fail").map(r => r.name)).toEqual(["Server /privacy", "Server /data-deletion"]);
  });

  it("passes a real clinic", () => {
    expect(checkSettings(env, realClinic()).filter((x) => x.level !== "ok")).toEqual([]);
  });
});

describe("preflight against Meta", () => {
  it("passes when the number, subscription and all templates are right", async () => {
    const r = await runPreflight(deps(fakeFetch()), env, realClinic());
    expect(r.filter((x) => x.level !== "ok")).toEqual([]);
    expect(r.map((x) => x.name)).toEqual(expect.arrayContaining([
      "Phone number", "Webhook subscription", "Template appointment_reminder (en)", "Server /health", "Webhook verify", "Claude",
    ]));
  });

  it("catches a pending template, a wrong value count and a missing one", async () => {
    const templates = [
      template("appointment_reminder", "Namaste {{1}}, appointment at {{2}} on {{3}}.", 2, "PENDING"),
      template("staff_alert", "Patient {{1}} needs help: {{2}}"),
    ];
    const r = await checkWhatsApp(deps(fakeFetch({ templates })), env, realClinic());
    const byName = Object.fromEntries(r.map((x) => [x.name, x]));
    expect(byName["Template appointment_reminder (en)"].detail).toContain("PENDING");
    expect(byName["Template staff_alert (en)"].detail).toContain("has 2 values");
    expect(byName["Template daily_summary (en)"].detail).toContain("not found");
  });

  it("only warns when the reset-code template is missing, but fails a wrong kind of template", async () => {
    const without = goodTemplates.filter((t) => t.name !== "staff_login_code");
    const r = await checkWhatsApp(deps(fakeFetch({ templates: without })), env, realClinic());
    const missing = r.find((x) => x.name === "Template staff_login_code (en)");
    expect(missing).toMatchObject({ level: "warn" });
    expect(missing?.detail).toContain("owner to send a new sign-in link");
    expect(r.filter((x) => x.level === "fail")).toEqual([]);

    const utility = [...without, codeTemplate("UTILITY", "QUICK_REPLY")];
    const bad = await checkWhatsApp(deps(fakeFetch({ templates: utility })), env, realClinic());
    expect(bad.find((x) => x.name === "Template staff_login_code (en)")).toMatchObject({ level: "fail" });
  });

  it("catches an app that is not subscribed and a bad token", async () => {
    const unsub = await checkWhatsApp(deps(fakeFetch({ subscribed: false })), env, realClinic());
    expect(unsub.find((x) => x.name === "Webhook subscription")?.level).toBe("fail");
    const bad = await checkWhatsApp(deps(fakeFetch({ phoneOk: false })), env, realClinic());
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatchObject({ level: "fail", name: "Phone number" });
  });

  it("asks for the business account ID instead of guessing", async () => {
    const f = fakeFetch();
    const r = await checkWhatsApp(deps(f), env, { ...realClinic(), businessAccountId: undefined });
    expect(r.at(-1)).toMatchObject({ level: "warn", name: "Templates" });
    expect(f.calls.some((c) => c.includes("message_templates"))).toBe(false);
  });

  it("catches a server still in demo mode or with another verify token", async () => {
    const r = await checkServer(deps(fakeFetch({ live: false, verify: "other" })), env);
    expect(r.filter(x => x.level === "fail").map(x => x.name)).toEqual(["Server /health", "Webhook verify"]);
  });

  it("reports a Claude key or model problem", async () => {
    const r = await runPreflight(deps(fakeFetch(), false), env, realClinic());
    expect(r.find((x) => x.name === "Claude")).toMatchObject({ level: "fail" });
  });
});

describe("failed delivery receipts", () => {
  const failedBody = (s: ReturnType<typeof setup>, to: string) => ({
    entry: [{ changes: [{ field: "messages", value: {
      metadata: { phone_number_id: s.clinic.phoneNumberId },
      statuses: [
        { id: "wamid.ok", status: "delivered", recipient_id: to, timestamp: "1765860000" },
        { id: "wamid.bad", status: "failed", recipient_id: to, timestamp: "1765860000",
          errors: [{ code: 132001, title: "Template name does not exist in the translation", error_data: { details: "template name (appointment_reminder) does not exist in hi" } }] },
      ],
    } }] }],
  });

  it("are parsed, and only failures become events", () => {
    const s = setup();
    const events = parseWebhook(failedBody(s, "919811111111"));
    expect(events).toEqual([expect.objectContaining({ kind: "failed", to: "919811111111", code: "132001" })]);
    expect(events[0].kind === "failed" && events[0].title).toContain("does not exist in hi");
  });

  it("show in the patient's chat for staff, once", async () => {
    const s = setup([{ text: "Namaste!" }]);
    await handleEvent(s.ctx, textEvent(s.clinic, "919811111111", "hi"));
    for (const ev of [...parseWebhook(failedBody(s, "919811111111")), ...parseWebhook(failedBody(s, "919811111111"))]) {
      await handleEvent(s.ctx, ev);
    }
    const system = recentMessages(s.db, s.clinic.id, "919811111111", 20).filter((m) => m.sender === "system");
    expect(system).toHaveLength(1);
    expect(system[0].body).toContain("132001");
    expect(s.sender.items).toHaveLength(1); // no reply is sent for a receipt
  });

  it("for staff numbers or unknown numbers only go to the log", async () => {
    const s = setup();
    const logs: string[] = [];
    s.ctx.log = (m) => logs.push(m);
    for (const ev of parseWebhook(failedBody(s, s.clinic.staffPhones[0]))) await handleEvent(s.ctx, ev);
    expect(recentMessages(s.db, s.clinic.id, s.clinic.staffPhones[0], 5)).toEqual([]);
    expect(logs.join("\n")).toContain("delivery failed");
  });
});
