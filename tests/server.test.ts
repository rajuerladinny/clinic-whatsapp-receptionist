import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";
import { setup } from "./helpers.js";

const servers: { close(): void }[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function start(s: ReturnType<typeof setup>, opts: { demo?: boolean; appSecret?: string } = {}) {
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
