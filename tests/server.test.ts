import { config } from "../src/config.js";
import { runScheduler } from "../src/scheduler.js";
import { NOW } from "./helpers.js";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server.js";
import { setup } from "./helpers.js";

const servers: { close(): void }[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function start(s: ReturnType<typeof setup>, opts: { demo?: boolean; appSecret?: string; standby?: boolean; scheduler?: boolean } = {}) {
  const server = createServer(s.ctx, opts).listen(0);
  servers.push(server);
  await new Promise((r) => server.once("listening", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const sign = (body: string, secret: string) => "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex");

describe("webhook", () => {
  it("rejects bad signatures and accepts good ones", async () => {
    const s = setup([{ text: "Namaste!" }]);
    const base = await start(s, { appSecret: "shh" });
    const body = JSON.stringify({
      entry: [{ changes: [{ field: "messages", value: {
        metadata: { phone_number_id: s.clinic.phoneNumberId },
        contacts: [{ wa_id: "919811111111", profile: { name: "Amit" } }],
        messages: [{ from: "919811111111", id: "wamid.x1", timestamp: "1765860000", type: "text", text: { body: "hi" } }],
      } }] }],
    });
    const bad = await fetch(`${base}/webhook`, { method: "POST", body, headers: { "content-type": "application/json", "x-hub-signature-256": sign(body, "wrong") } });
    expect(bad.status).toBe(401);
    const good = await fetch(`${base}/webhook`, { method: "POST", body, headers: { "content-type": "application/json", "x-hub-signature-256": sign(body, "shh") } });
    expect(good.status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    expect(s.sender.items.map((i) => i.text)).toEqual(["Namaste!"]);
  });

  it("rolls back an entire signed batch and requests redelivery if the inbox write fails", async () => {
    const s = setup();
    const base = await start(s, { appSecret: "test" });
    const body = JSON.stringify({ entry: [{ changes: [{ field: "messages", value: {
      metadata: { phone_number_id: s.clinic.phoneNumberId },
      messages: ["one", "two"].map(id => ({ from: "919811111111", id, type: "text", text: { body: id } })),
    } }] }] });
    const post = () => fetch(base + "/webhook", { method: "POST", body, headers: { "x-hub-signature-256": sign(body, "test") } });
    s.db.exec(`CREATE TRIGGER fail_write BEFORE INSERT ON inbox WHEN NEW.event_id = 'two'
      BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    expect((await post()).status).toBe(503);
    expect(s.db.prepare("SELECT * FROM inbox").all()).toHaveLength(0);
    expect(s.ai.requests).toHaveLength(0);
    s.db.exec("DROP TRIGGER fail_write");
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(200);
    expect(s.ai.requests).toHaveLength(2);
    expect(s.db.prepare("SELECT body FROM messages WHERE sender = 'patient' ORDER BY id").all()).toEqual([{ body: "one" }, { body: "two" }]);
  });

  it("answers Meta's verification request", async () => {
    const base = await start(setup());
    const res = await fetch(`${base}/webhook?hub.mode=subscribe&hub.verify_token=change-me&hub.challenge=42`);
    expect(await res.text()).toBe("42");
  });
});

describe("dashboard", () => {
  it("needs the clinic key", async () => {
    const s = setup();
    const base = await start(s);
    const none = await fetch(`${base}/dashboard/${s.clinic.id}`, { redirect: "manual" });
    expect(none.status).toBe(303);
    expect(none.headers.get("location")).toContain(`/dashboard/${s.clinic.id}/login`);
    const ok = await fetch(`${base}/dashboard/${s.clinic.id}?k=${s.clinic.dashboardKey}`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain("Smile Dental Clinic");
    // The key is in the URL: it must not leak to other sites, search engines or caches.
    expect(ok.headers.get("referrer-policy")).toBe("no-referrer");
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(ok.headers.get("x-robots-tag")).toContain("noindex");
  });
});

describe("demo chat", () => {
  it("replies without sending real messages", async () => {
    const s = setup([{ text: "Demo reply" }]);
    const base = await start(s, { demo: true });
    const res = await fetch(`${base}/demo/${s.clinic.id}/send`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ from: "919900000001", text: "hello" }),
    });
    expect((await res.json()).replies[0].text).toBe("Demo reply");
    expect(s.sender.items).toHaveLength(0); // main sender untouched
  });
});

describe("host isolation", () => {
  const send = (base: string, id: string, text: string, cookie = "") => fetch(`${base}/demo/${id}/send`, {
    method: "POST", headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ from: "919800000000", text }),
  });

  it("serves only public health and policy pages on standby", async () => {
    const s = setup();
    const base = await start(s, { standby: true, demo: true, scheduler: true });
    expect(await (await fetch(base + "/health")).json()).toMatchObject({ standby: true, demo: false, scheduler: false });
    for (const route of ["/privacy", "/data-deletion"]) expect((await fetch(base + route)).status).toBe(200);
    for (const route of ["/webhook", "/payments/razorpay/" + s.clinic.id, "/demo/" + s.clinic.id + "/send"]) {
      expect((await fetch(base + route, { method: "POST" })).status).toBe(503);
    }
    expect((await fetch(base + "/dashboard/" + s.clinic.id)).status).toBe(503);
    expect(s.ai.requests).toHaveLength(0);
    expect(s.sender.items).toHaveLength(0);
  });

  it("does not advertise or serve a disabled demo or an arbitrary clinic", async () => {
    const s = setup([], { id: "private-clinic" });
    const old = config.siteDemoClinic;
    try {
      config.siteDemoClinic = "smile-dental-demo";
      const off = await start(s, { demo: false });
      expect(await (await fetch(off)).text()).not.toContain('href="/demo/');
      expect((await send(off, "smile-dental-demo", "hi")).status).toBe(404);
      config.siteDemoClinic = s.clinic.id;
      const on = await start(s, { demo: true });
      expect(await (await fetch(on)).text()).not.toContain('href="/demo/');
      expect((await fetch(on + "/demo/private-clinic")).status).toBe(404);
      expect((await send(on, s.clinic.id, "hi")).status).toBe(404);
      expect(s.ai.requests).toHaveLength(0);
    } finally {
      config.siteDemoClinic = old;
    }
  });

  it("keeps demo bookings, alerts, payments and history out of the real clinic and other sessions", async () => {
    const s = setup([
      { tools: [{ name: "book_appointment", input: { date: "2026-12-17", time: "10:00", patient_name: "Amit", reason: "" } }] },
      { text: "Booked." },
      { tools: [{ name: "list_my_appointments", input: {} }] }, { text: "Found." },
      { tools: [{ name: "list_my_appointments", input: {} }] }, { text: "Empty." },
      { tools: [{ name: "handover_to_staff", input: { kind: "patient_request", reason: "help" } }] }, { text: "OK" },
    ], {
      name: "Private Clinic", payments: { depositRupees: 100, holdMinutes: 30, note: "private",
        razorpayKeyId: "demo", razorpayKeySecret: "demo", razorpayWebhookSecret: "demo" },
    });
    const createLink = vi.fn();
    s.ctx.payments = { createLink, cancelLink: vi.fn() };
    const base = await start(s, { demo: true });
    const first = await send(base, s.clinic.id, "Book for Amit");
    const cookie = first.headers.get("set-cookie")!.split(";")[0];
    expect(await first.json()).toMatchObject({ replies: [{ text: "Booked." }] });
    await send(base, s.clinic.id, "My visits", cookie);
    expect(JSON.stringify(s.ai.requests[3].messages.at(-1))).toContain("appointment_id");
    await send(base, s.clinic.id, "My visits");
    expect(JSON.stringify(s.ai.requests[5])).not.toContain("Amit");
    expect(JSON.stringify(s.ai.requests[5].messages.at(-1))).not.toContain("appointment_id");
    await send(base, s.clinic.id, "Help", cookie);
    expect(JSON.stringify(s.ai.requests)).not.toContain("Private Clinic");
    await runScheduler(s.ctx, NOW + 8 * 3600_000);
    expect(createLink).not.toHaveBeenCalled();
    expect(s.sender.items).toHaveLength(0);
    for (const table of ["patients", "messages", "appointments", "payments", "handovers", "seen_messages", "usage"]) {
      expect(s.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
  });
});
