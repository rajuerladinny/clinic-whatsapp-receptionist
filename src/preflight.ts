// Go-live checks: is this server, this clinic and this WhatsApp account ready for real
// patients? Run with `npm run preflight -- <clinic-id>` (see docs/GO-LIVE.md).
// Every check only reads, except the optional test alert, which sends one template.
import { listStaff } from "./auth.js";
import type { Db } from "./db.js";
import { deletionPage, policyFacts, privacyPage } from "./privacy.js";
import type { ClinicProfile } from "./clinic.js";
import { depositsOn } from "./deposits.js";
import { doctorsOf, multiDoctor } from "./doctors.js";
import { LANGUAGES } from "./i18n.js";
import { RazorpayGateway } from "./razorpay.js";

export type Level = "ok" | "warn" | "fail";
export interface CheckResult { level: Level; name: string; detail: string }

export interface PreflightEnv {
  publicBaseUrl: string;
  whatsappToken: string;
  whatsappAppSecret: string;
  whatsappVerifyToken: string;
  whatsappApiBase: string;
  anthropicApiKey: string;
  /** Backup settings; optional (see src/config.ts). */
  backupS3Url?: string;
  backupS3AccessKeyId?: string;
  backupS3SecretAccessKey?: string;
  backupEncryptionKey?: string;
  /** Sarvam AI key for voice notes; optional. */
  sarvamApiKey?: string;
  aiModel: string;
  demoMode: boolean;
  standby?: boolean;
  operatorName?: string;
  privacyEmail?: string;
  hostingProvider?: string;
  backupKeep?: number;
  offsiteRetentionDays?: number;
}

export interface PreflightDeps {
  fetch: typeof fetch;
  /** Checks the Claude key and that the model can be used (no tokens are spent). */
  checkModel: (model: string) => Promise<void>;
}

/** Template name -> the number of {{n}} values and quick-reply buttons the app sends. */
export function expectedTemplates(clinic: ClinicProfile): { name: string; params: number; quickReplies: number; otp?: boolean; language?: string }[] {
  // Patient templates are also checked in each extra language the clinic lists.
  const patient = [
    { name: clinic.templates.reminder, params: 3, quickReplies: 2 },
    ...(clinic.reviews.link ? [{ name: clinic.templates.reviewRequest, params: 3, quickReplies: 0 }] : []),
    ...(clinic.followUps.rules.length ? [{ name: clinic.templates.followUp, params: 3, quickReplies: 2 }] : []),
  ];
  return [
    ...patient,
    { name: clinic.templates.staffAlert, params: 3, quickReplies: 0 },
    { name: clinic.templates.dailySummary, params: 8, quickReplies: 0 },
    ...clinic.templates.languages.flatMap((language) => patient.map((t) => ({ ...t, language }))),
    // Optional: without it staff can't reset a forgotten password themselves (the owner still can).
    { name: clinic.templates.loginCode, params: 1, quickReplies: 0, otp: true },
  ];
}

export function checkSignIns(db: Db, clinicId: string): CheckResult {
  const users = listStaff(db, clinicId);
  const owners = users.filter(u => u.role === "owner" && u.password_hash);
  const name = "Dashboard sign-ins";
  if (!owners.length) return { level: "fail", name, detail: "An active owner must finish password setup. See npm run add-staff." };
  const pending = users.filter(u => !u.password_hash).length;
  return { level: pending ? "warn" : "ok", name,
    detail: `${owners.length} active owner(s), ${users.length - pending} completed sign-in(s), ${pending} pending invitation(s).` };
}

export function checkSettings(env: PreflightEnv, clinic: ClinicProfile): CheckResult[] {
  const out: CheckResult[] = [];
  const add = (level: Level, name: string, detail: string) => out.push({ level, name, detail });

  if (!/^https:\/\//.test(env.publicBaseUrl) || /localhost|127\.0\.0\.1/.test(env.publicBaseUrl)) {
    add("fail", "PUBLIC_BASE_URL", `"${env.publicBaseUrl}" must be the public https address of this server (Meta and staff links use it).`);
  } else add("ok", "PUBLIC_BASE_URL", env.publicBaseUrl);

  add(env.whatsappToken ? "ok" : "fail", "WHATSAPP_TOKEN", env.whatsappToken ? "set" : "missing: the server is in demo mode and sends nothing.");
  add(env.whatsappAppSecret ? "ok" : "fail", "WHATSAPP_APP_SECRET", env.whatsappAppSecret ? "set" : "missing: the live server refuses every webhook without it.");
  if (!env.whatsappVerifyToken || env.whatsappVerifyToken === "change-me") {
    add("fail", "WHATSAPP_VERIFY_TOKEN", "still the default; set a long random word and type the same in Meta's webhook settings.");
  } else add("ok", "WHATSAPP_VERIFY_TOKEN", "set");
  add(env.anthropicApiKey ? "ok" : "warn", "ANTHROPIC_API_KEY", env.anthropicApiKey ? "set" : "not set here; fine only if the server signs in to Claude another way.");
  if (!env.backupS3Url) {
    add("warn", "Backups", "local copies only (same disk as the database). Set BACKUP_S3_URL and the other BACKUP_ settings for an off-site copy (docs/GO-LIVE.md).");
  } else if (!URL.canParse(env.backupS3Url) || new URL(env.backupS3Url).protocol !== "https:") {
    add("fail", "Backups", "Set a valid HTTPS bucket URL.");
  } else if (!env.backupEncryptionKey || !/^[0-9a-f]{64}$/i.test(env.backupEncryptionKey)) {
    add("fail", "Backups", "BACKUP_ENCRYPTION_KEY must be 64 hex characters (openssl rand -hex 32); without it nothing is uploaded.");
  } else if (!env.backupS3AccessKeyId || !env.backupS3SecretAccessKey) {
    add("fail", "Backups", "BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY are needed for the off-site copy.");
  } else add("ok", "Backups", `nightly, encrypted, to ${new URL(env.backupS3Url).host}`);
  if (!clinic.voiceNotes) add("ok", "Voice notes", "turned off for this clinic (voiceNotes: false); patients are asked to type.");
  else if (env.sarvamApiKey) add("ok", "Voice notes", "SARVAM_API_KEY set; voice notes up to about 30 seconds are turned into text.");
  else add("warn", "Voice notes", "SARVAM_API_KEY not set, so voice notes get a \"please type\" reply and a staff alert.");
  if (env.demoMode) add("fail", "DEMO_MODE", "Disable the public demo before the pilot.");
  if (env.standby) add("fail", "STANDBY_MODE", "Standby is for recovery only. Check the host cutover plan.");
  if (!env.operatorName?.trim() || !env.hostingProvider?.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(env.privacyEmail ?? "")) {
    add("fail", "Privacy settings", "Set OPERATOR_NAME, HOSTING_PROVIDER and a valid PRIVACY_EMAIL.");
  }
  if (env.backupKeep !== undefined && (!Number.isSafeInteger(env.backupKeep) || env.backupKeep < 1)) {
    add("fail", "Backup copies", "BACKUP_KEEP must be a positive whole number of local copies.");
  }
  if (env.backupS3Url && (!Number.isSafeInteger(env.offsiteRetentionDays) || (env.offsiteRetentionDays ?? 0) <= 0)) {
    add("fail", "Off-site retention", "Verify the bucket lifecycle and set BACKUP_S3_RETENTION_DAYS to its expiry in days.");
  }

  if (clinic.staffPhones.length === 0) add("fail", "Staff phones", "none: nobody would get hand-over alerts or the nightly summary.");
  else add("ok", "Staff phones", clinic.staffPhones.map((p) => `+${p}`).join(", "));
  const openDays = Object.values(clinic.hours).filter((d) => d.length > 0).length;
  add(openDays ? "ok" : "fail", "Opening hours", openDays ? `${openDays} day(s) a week` : "no open days: nothing can be booked.");
  {
    const names = clinic.languages.map((l) => LANGUAGES[l]).join(", ");
    const templateLangs = [clinic.templates.language, ...clinic.templates.languages].map((t) => t.split("_")[0]);
    const noTemplate = clinic.languages.filter((l) => !templateLangs.includes(l) && l !== "en" && l !== "hi");
    const translated = clinic.languages.filter((l) => l !== "en" && l !== "hi");
    if (noTemplate.length) {
      add("warn", "Languages", `replies in ${names}. No approved templates in ${noTemplate.map((l) => LANGUAGES[l]).join(", ")}, so reminders sent after the 24-hour window go out in ${clinic.templates.language}. Add them to templates.languages once Meta approves them.`);
    } else add("ok", "Languages", `replies in ${names}`);
    if (translated.length) {
      add("warn", "Translations", `have a native speaker read the ${translated.map((l) => LANGUAGES[l]).join(", ")} messages in src/i18n.ts once (docs/GO-LIVE.md); they were written for this app.`);
    }
  }
  if (multiDoctor(clinic)) {
    const ds = doctorsOf(clinic);
    const closed = ds.filter((d) => !Object.values(d.hours).some((r) => r.length > 0));
    if (closed.length) add("fail", "Doctors", `${closed.map((d) => d.name).join(", ")} ha${closed.length > 1 ? "ve" : "s"} no hours, so patients can't book them.`);
    else add("ok", "Doctors", ds.map((d) => `${d.name}: ${Object.values(d.hours).filter((r) => r.length > 0).length} day(s) a week`).join("; "));
  }
  if (/example|change|replace|sample|test|1234/i.test(clinic.dashboardKey) || clinic.dashboardKey.length < 24) {
    add("fail", "Dashboard key", "looks like a sample or is short; use 24+ random characters (e.g. `openssl rand -hex 16`).");
  } else add("ok", "Dashboard key", "long and random-looking");
  if (!clinic.reviews.link) {
    add("warn", "Google review link", "not set, so patients are not asked for reviews. Add reviews.link from Google Business Profile (see docs/GO-LIVE.md).");
  } else if (!/(^|\.)(google\.[a-z.]+|g\.page)$/i.test(new URL(clinic.reviews.link).hostname)) {
    add("warn", "Google review link", `${clinic.reviews.link} is not a Google address; check it opens the clinic's review box.`);
  } else add("ok", "Google review link", `${clinic.reviews.link}, sent ${clinic.reviews.delayHours} h after a visit`);
  const rules = clinic.followUps.rules;
  if (rules.length === 0) {
    add("warn", "Follow-up reminders", "no rules, so patients get no follow-up reminders. Add followUps.rules to the clinic file (see docs/GO-LIVE.md).");
  } else {
    add("ok", "Follow-up reminders", rules.map((r) => `${r.name} after ${r.afterDays} days`).join("; ") +
      (clinic.followUps.defaultRule ? `; otherwise ${clinic.followUps.defaultRule}` : "; no follow-up when no rule matches"));
  }
  const pay = clinic.payments;
  const payKeys = [pay.razorpayKeyId, pay.razorpayKeySecret, pay.razorpayWebhookSecret].filter(Boolean).length;
  if (!pay.depositRupees) {
    add("ok", "Advance deposits", payKeys ? "off: Razorpay keys are set but depositRupees is not." : "off (no depositRupees).");
  } else if (payKeys < 3) {
    add("fail", "Advance deposits", "depositRupees is set but razorpayKeyId, razorpayKeySecret and razorpayWebhookSecret are not all set, so deposits stay off.");
  } else {
    add("ok", "Advance deposits", `Rs ${pay.depositRupees}, slot held ${pay.holdMinutes} min. Razorpay webhook URL: ${env.publicBaseUrl}/payments/razorpay/${clinic.id} (event payment_link.paid).`);
  }
  if (/smile dental|example/i.test(clinic.name) || clinic.phoneNumberId === "000000000000000") {
    add("fail", "Clinic details", `"${clinic.name}" looks like the demo clinic. Replace it with the real clinic's details.`);
  }
  return out;
}

async function graph(deps: PreflightDeps, env: PreflightEnv, token: string, path: string): Promise<any> {
  const res = await deps.fetch(`${env.whatsappApiBase}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
  return body;
}

export async function checkWhatsApp(deps: PreflightDeps, env: PreflightEnv, clinic: ClinicProfile): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const token = clinic.accessToken || env.whatsappToken;
  if (!token) return out;

  try {
    const n = await graph(deps, env, token, `${clinic.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`);
    out.push({ level: "ok", name: "Phone number", detail: `${n.display_phone_number ?? "?"} (${n.verified_name ?? "no name"}), quality ${n.quality_rating ?? "unknown"}` });
    if (n.quality_rating === "RED") out.push({ level: "warn", name: "Quality rating", detail: "RED: Meta may limit this number. Check WhatsApp Manager first." });
  } catch (err) {
    out.push({ level: "fail", name: "Phone number", detail: `Meta refused phone_number_id ${clinic.phoneNumberId} with this token: ${(err as Error).message}` });
    return out;
  }

  if (!clinic.businessAccountId) {
    out.push({ level: "warn", name: "Templates", detail: "add businessAccountId (WhatsApp Business Account ID) to the clinic file so preflight can check templates and webhooks." });
    return out;
  }

  try {
    const subs = await graph(deps, env, token, `${clinic.businessAccountId}/subscribed_apps`);
    out.push((subs.data ?? []).length
      ? { level: "ok", name: "Webhook subscription", detail: "An app is subscribed. Confirm the intended app and number with a test phone." }
      : { level: "fail", name: "Webhook subscription", detail: `no app is subscribed, so no patient message will reach the server. POST ${env.whatsappApiBase}/${clinic.businessAccountId}/subscribed_apps once with the token.` });
  } catch (err) {
    out.push({ level: "fail", name: "Webhook subscription", detail: (err as Error).message });
  }

  let templates: any[] = [];
  try {
    templates = (await graph(deps, env, token, `${clinic.businessAccountId}/message_templates?fields=name,status,language,category,components&limit=250`)).data ?? [];
  } catch (err) {
    out.push({ level: "fail", name: "Templates", detail: `could not list templates: ${(err as Error).message}` });
    return out;
  }
  for (const want of expectedTemplates(clinic)) {
    const language = want.language ?? clinic.templates.language;
    const name = `Template ${want.name} (${language})`;
    const t = templates.find((x) => x.name === want.name && x.language === language);
    const missing = want.otp ? "warn" : "fail";
    const why = want.otp ? " Until then staff who forget their password need the owner to send a new sign-in link." : "";
    if (!t) { out.push({ level: missing, name, detail: `not found. Submit it as in docs/whatsapp-templates.md.${why}` }); continue; }
    if (t.status !== "APPROVED") { out.push({ level: missing, name, detail: `status ${t.status}; it must be APPROVED.${why}` }); continue; }
    const body = (t.components ?? []).find((c: any) => c.type === "BODY")?.text ?? "";
    const params = new Set(String(body).match(/\{\{\d+\}\}/g) ?? []).size;
    const quickReplies = ((t.components ?? []).find((c: any) => c.type === "BUTTONS")?.buttons ?? [])
      .filter((b: any) => b.type === "QUICK_REPLY").length;
    const otpButtons = ((t.components ?? []).find((c: any) => c.type === "BUTTONS")?.buttons ?? [])
      .filter((b: any) => b.type === "OTP").length;
    if (want.otp && (t.category !== "AUTHENTICATION" || otpButtons !== 1)) {
      out.push({ level: "fail", name, detail: "must be an Authentication template with a Copy code button. Every reset code would fail to send." });
    } else if (params !== want.params || quickReplies !== want.quickReplies) {
      out.push({ level: "fail", name, detail: `has ${params} values and ${quickReplies} quick-reply buttons; the app sends ${want.params} and ${want.quickReplies}. Every send would fail.` });
    } else out.push({ level: "ok", name, detail: "approved, values and buttons match" });
  }
  return out;
}

export async function checkServer(deps: PreflightDeps, env: PreflightEnv): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  if (!/^https:\/\//.test(env.publicBaseUrl)) return out;
  try {
    const response = await deps.fetch(`${env.publicBaseUrl}/health`, { redirect: "error" });
    const health: any = await response.json();
    const ready = response.ok && health?.ok === true && health.whatsapp === "configured" &&
      health.scheduler === true && health.standby === false && health.demo === false;
    out.push(ready
      ? { level: "ok", name: "Server /health", detail: "Scheduler enabled, demo off, WhatsApp token configured. Device delivery still needs testing." }
      : { level: "fail", name: "Server /health", detail: "Check the deployed version, token, standby mode, scheduler and demo settings." });
    const b = health?.backup;
    if (b && typeof b === "object") {
      out.push(b.ok
        ? { level: "ok", name: "Last backup", detail: `worked at ${b.at}` }
        : { level: "fail", name: "Last backup", detail: `failed at ${b.at}; see the server log ("Backup failed") and docs/GO-LIVE.md.` });
    } else if (b) {
      out.push({ level: "ok", name: "Last backup", detail: "none since the server started; the first runs after BACKUP_HOUR." });
    }
  } catch (err) {
    out.push({ level: "fail", name: "Server /health", detail: `not reachable: ${(err as Error).message}` });
    return out;
  }
  const facts = policyFacts(env);
  for (const [path, expected] of [["/privacy", privacyPage(facts)], ["/data-deletion", deletionPage(facts)]]) {
    const name = "Server " + path;
    try {
      const res = await deps.fetch(env.publicBaseUrl + path, { redirect: "error" });
      const article = (html: string) => html.match(/<article\b[^>]*>[\s\S]*?<\/article>/)?.[0]?.replace(/\s+/g, " ");
      const actual = article(await res.text());
      out.push(res.ok && res.headers.get("content-type")?.includes("text/html") && actual && actual === article(expected)
        ? { level: "ok", name, detail: "Public page matches the configured policy." }
        : { level: "fail", name, detail: "Missing or different from the configured policy. Check the host, contact and backup settings." });
    } catch {
      out.push({ level: "fail", name, detail: "Public policy page not reachable." });
    }
  }
  try {
    const challenge = String(Date.now());
    const res = await deps.fetch(`${env.publicBaseUrl}/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(env.whatsappVerifyToken)}&hub.challenge=${challenge}`, { redirect: "error" });
    out.push(res.ok && (await res.text()) === challenge
      ? { level: "ok", name: "Webhook verify", detail: "the server accepts this verify token" }
      : { level: "fail", name: "Webhook verify", detail: "the server's WHATSAPP_VERIFY_TOKEN differs from the one here." });
  } catch (err) {
    out.push({ level: "fail", name: "Webhook verify", detail: (err as Error).message });
  }
  return out;
}

export async function checkClaude(deps: PreflightDeps, env: PreflightEnv): Promise<CheckResult[]> {
  try {
    await deps.checkModel(env.aiModel);
    return [{ level: "ok", name: "Claude", detail: `key works and ${env.aiModel} is available` }];
  } catch (err) {
    return [{ level: "fail", name: "Claude", detail: `${env.aiModel}: ${(err as Error).message}` }];
  }
}

/** Read-only check that the clinic's Razorpay keys work (lists one payment link). */
export async function checkPayments(deps: PreflightDeps, clinic: ClinicProfile): Promise<CheckResult[]> {
  if (!depositsOn(clinic)) return [];
  try {
    await new RazorpayGateway({ fetch: deps.fetch }).checkKeys(clinic);
    return [{ level: "ok", name: "Razorpay keys", detail: "accepted by Razorpay" }];
  } catch (err) {
    return [{ level: "fail", name: "Razorpay keys", detail: (err as Error).message }];
  }
}

export async function runPreflight(deps: PreflightDeps, env: PreflightEnv, clinic: ClinicProfile): Promise<CheckResult[]> {
  return [
    ...checkSettings(env, clinic),
    ...(await checkWhatsApp(deps, env, clinic)),
    ...(await checkServer(deps, env)),
    ...(await checkClaude(deps, env)),
    ...(await checkPayments(deps, clinic)),
  ];
}
