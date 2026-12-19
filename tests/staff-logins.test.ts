import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  LoginLimiter, addStaff, checkLogin, clinicUsesLogins, hashPassword, issueSetupLink, normalizePhone, removeStaff,
  sessionUser, setPassword, staffBySetupToken, startSession, verifyPassword,
} from "../src/auth.js";
import { getOrCreatePatient, insertAppointment, touchInbound } from "../src/db.js";
import { dashboardLink, raiseHandover } from "../src/handler.js";
import { createServer } from "../src/server.js";
import { NOW, setup } from "./helpers.js";

const servers: { close(): void }[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function start(s: ReturnType<typeof setup>) {
  const server = createServer(s.ctx).listen(0);
  servers.push(server);
  await new Promise((r) => server.once("listening", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A tiny browser: keeps cookies, follows redirects, and fills in the page's CSRF field. */
function browser(base: string) {
  const jar = new Map<string, string>();
  let lastHtml = "";
  const go = async (path: string, init: RequestInit = {}): Promise<{ status: number; url: string; html: string }> => {
    let url = new URL(path, base).toString();
    let res = await fetch(url, { ...init, redirect: "manual", headers: { ...(init.headers ?? {}), cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    for (let hops = 0; ; hops++) {
      for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(";");
        const [k, v] = pair.split("=");
        if (/Max-Age=0/.test(c)) jar.delete(k); else jar.set(k, v);
      }
      if (res.status !== 303 || hops > 5) break;
      url = new URL(res.headers.get("location")!, url).toString();
      res = await fetch(url, { redirect: "manual", headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    }
    lastHtml = await res.text();
    return { status: res.status, url, html: lastHtml };
  };
  const csrf = () => /name="csrf" value="([^"]+)"/.exec(lastHtml)?.[1] ?? "";
  return {
    jar,
    get: (path: string) => go(path),
    post: (path: string, fields: Record<string, string>, withCsrf = true) =>
      go(path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ ...(withCsrf ? { csrf: csrf() } : {}), ...fields }).toString() }),
  };
}

const PASSWORD = "Neem-tree-42";

/** An owner who has set a password, signed in through the real pages. */
async function ownerSignedIn(s: ReturnType<typeof setup>, base: string) {
  const r = addStaff(s.db, s.clinic.id, { phone: "98000 11111", name: "Dr Priya", role: "owner" });
  if (!r.ok) throw new Error(r.error);
  const b = browser(base);
  await b.get(`/dashboard/${s.clinic.id}/setup/${r.setupToken}`);
  const done = await b.post(`/dashboard/${s.clinic.id}/setup/${r.setupToken}`, { password: PASSWORD, confirm: PASSWORD }, false);
  return { b, owner: r.user, done };
}

describe("accounts and passwords", () => {
  it("hashes passwords and checks them", () => {
    const h = hashPassword(PASSWORD);
    expect(h).not.toContain(PASSWORD);
    expect(verifyPassword(PASSWORD, h)).toBe(true);
    expect(verifyPassword("wrong-password", h)).toBe(false);
  });

  it("normalizes Indian mobile numbers", () => {
    expect(normalizePhone("98000 11111")).toBe("919800011111");
    expect(normalizePhone("+91 98000-11111")).toBe("919800011111");
    expect(normalizePhone("098000 11111")).toBe("919800011111");
  });

  it("uses a setup link once, and only before it expires", () => {
    const s = setup();
    const r = addStaff(s.db, s.clinic.id, { phone: "9800011111", name: "Asha", role: "staff" }, NOW);
    if (!r.ok) throw new Error(r.error);
    expect(staffBySetupToken(s.db, s.clinic.id, r.setupToken, NOW + 73 * 3600_000)).toBeUndefined();
    const user = staffBySetupToken(s.db, s.clinic.id, r.setupToken, NOW)!;
    setPassword(s.db, user, PASSWORD);
    expect(staffBySetupToken(s.db, s.clinic.id, r.setupToken, NOW)).toBeUndefined();
    expect(checkLogin(s.db, s.clinic.id, "9800011111", PASSWORD)?.name).toBe("Asha");
    expect(checkLogin(s.db, s.clinic.id, "9800011111", "nope-nope-nope")).toBeUndefined();
    expect(checkLogin(s.db, s.clinic.id, "9800099999", PASSWORD)).toBeUndefined();
  });

  it("a new link ends the old password and every session", () => {
    const s = setup();
    const r = addStaff(s.db, s.clinic.id, { phone: "9800011111", name: "Asha", role: "staff" });
    if (!r.ok) throw new Error(r.error);
    setPassword(s.db, r.user, PASSWORD);
    const { token } = startSession(s.db, r.user);
    expect(sessionUser(s.db, s.clinic.id, token)).toBeDefined();
    issueSetupLink(s.db, r.user);
    expect(sessionUser(s.db, s.clinic.id, token)).toBeUndefined();
    expect(checkLogin(s.db, s.clinic.id, "9800011111", PASSWORD)).toBeUndefined();
  });

  it("keeps at least one owner and refuses duplicate numbers", () => {
    const s = setup();
    const r = addStaff(s.db, s.clinic.id, { phone: "9800011111", name: "Dr Priya", role: "owner" });
    if (!r.ok) throw new Error(r.error);
    expect(removeStaff(s.db, s.clinic.id, r.user.id).ok).toBe(false);
    expect(addStaff(s.db, s.clinic.id, { phone: "+91 98000 11111", name: "Again", role: "staff" }).ok).toBe(false);
  });

  it("sessions are scoped to one clinic and expire", () => {
    const s = setup();
    const r = addStaff(s.db, s.clinic.id, { phone: "9800011111", name: "Asha", role: "staff" });
    if (!r.ok) throw new Error(r.error);
    setPassword(s.db, r.user, PASSWORD);
    const { token } = startSession(s.db, r.user, NOW);
    expect(sessionUser(s.db, "other-clinic", token, NOW)).toBeUndefined();
    expect(sessionUser(s.db, s.clinic.id, token, NOW + 31 * 24 * 3600_000)).toBeUndefined();
  });

  it("blocks a number after 5 wrong passwords for 15 minutes", () => {
    const l = new LoginLimiter();
    for (let i = 0; i < 5; i++) l.fail("c", "91980", "1.1.1.1", NOW);
    expect(l.blocked("c", "91980", "1.1.1.1", NOW)).toBe(true);
    expect(l.blocked("c", "91981", "1.1.1.1", NOW)).toBe(false);
    expect(l.blocked("c", "91980", "1.1.1.1", NOW + 16 * 60_000)).toBe(false);
  });
});

describe("switching from the shared link", () => {
  it("the shared link works until someone sets a password, then alert links drop the key", async () => {
    const s = setup();
    const base = await start(s);
    expect(dashboardLink(s.db, s.clinic)).toContain("?k=");
    const r = addStaff(s.db, s.clinic.id, { phone: "9800011111", name: "Dr Priya", role: "owner" });
    if (!r.ok) throw new Error(r.error);
    // Added but not signed up yet: nothing changes, so nobody is locked out.
    expect(clinicUsesLogins(s.db, s.clinic.id)).toBe(false);
    expect((await fetch(`${base}/dashboard/${s.clinic.id}?k=${s.clinic.dashboardKey}`)).status).toBe(200);

    setPassword(s.db, r.user, PASSWORD);
    expect(dashboardLink(s.db, s.clinic, "919811111111")).toBe(`http://localhost:3000/dashboard/${s.clinic.id}/chat/919811111111`);
    const old = await browser(base).get(`/dashboard/${s.clinic.id}?k=${s.clinic.dashboardKey}`);
    expect(old.url).toContain("/login");
    expect(old.html).toContain("replaced by personal sign-ins");
  });

  it("staff alerts on WhatsApp carry the key-free link", async () => {
    const s = setup();
    const r = addStaff(s.db, s.clinic.id, { phone: "9800011111", name: "Dr Priya", role: "owner" });
    if (!r.ok) throw new Error(r.error);
    setPassword(s.db, r.user, PASSWORD);
    await raiseHandover(s.ctx, s.clinic, "919811111111", "Amit", "unanswered", "Asked about insurance");
    const alert = s.sender.items.find((i) => i.kind === "template")!;
    expect(alert.template!.params[2]).not.toContain("k=");
  });
});

describe("dashboard sign-in", () => {
  it("sets a password from the link, lands on the dashboard, and returns to the page asked for", async () => {
    const s = setup();
    const base = await start(s);
    const { b, done } = await ownerSignedIn(s, base);
    expect(done.status).toBe(200);
    expect(done.html).toContain("Dr Priya");
    expect(done.html).toContain("Sign out");

    getOrCreatePatient(s.db, s.clinic.id, "919811111111", "Amit");
    await b.post(`/dashboard/${s.clinic.id}/logout`, {});
    const asked = await b.get(`/dashboard/${s.clinic.id}/chat/919811111111`);
    expect(asked.url).toContain("/login?next=");
    const next = new URL(asked.url).searchParams.get("next")!;
    const signedIn = await b.post(`/dashboard/${s.clinic.id}/login`, { phone: "98000 11111", password: PASSWORD, next }, false);
    expect(signedIn.url).toContain("/chat/919811111111");
    expect(signedIn.html).toContain("Amit");
  });

  it("the session cookie is HttpOnly, scoped to the clinic and SameSite", async () => {
    const s = setup();
    const base = await start(s);
    const r = addStaff(s.db, s.clinic.id, { phone: "9800011111", name: "Dr Priya", role: "owner" });
    if (!r.ok) throw new Error(r.error);
    const res = await fetch(`${base}/dashboard/${s.clinic.id}/setup/${r.setupToken}`, {
      method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ password: PASSWORD, confirm: PASSWORD }).toString(),
    });
    const cookie = res.headers.getSetCookie()[0];
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain(`Path=/dashboard/${s.clinic.id}`);
    expect(cookie).toContain("SameSite=Lax");
  });

  it("rejects a wrong password, then locks after too many tries", async () => {
    const s = setup();
    const base = await start(s);
    await ownerSignedIn(s, base);
    const b = browser(base);
    const wrong = await b.post(`/dashboard/${s.clinic.id}/login`, { phone: "9800011111", password: "wrong-password" }, false);
    expect(wrong.status).toBe(401);
    for (let i = 0; i < 4; i++) await b.post(`/dashboard/${s.clinic.id}/login`, { phone: "9800011111", password: "wrong-password" }, false);
    const locked = await b.post(`/dashboard/${s.clinic.id}/login`, { phone: "9800011111", password: PASSWORD }, false);
    expect(locked.status).toBe(429);
  });

  it("refuses a form posted without the page's CSRF token", async () => {
    const s = setup();
    const base = await start(s);
    const { b } = await ownerSignedIn(s, base);
    getOrCreatePatient(s.db, s.clinic.id, "919811111111", "Amit");
    const forged = await b.post(`/dashboard/${s.clinic.id}/chat/919811111111/takeover`, {}, false);
    expect(forged.status).toBe(403);
  });

  it("does not redirect to other sites after sign-in", async () => {
    const s = setup();
    const base = await start(s);
    await ownerSignedIn(s, base);
    const res = await fetch(`${base}/dashboard/${s.clinic.id}/login`, {
      method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ phone: "9800011111", password: PASSWORD, next: "https://evil.example/" }).toString(),
    });
    expect(res.headers.get("location")).toBe(`/dashboard/${s.clinic.id}`);
  });
});

describe("staff management and activity", () => {
  it("an owner adds staff, who signs up from the link; staff cannot manage sign-ins", async () => {
    const s = setup();
    const base = await start(s);
    const { b } = await ownerSignedIn(s, base);
    await b.get(`/dashboard/${s.clinic.id}/staff`);
    const added = await b.post(`/dashboard/${s.clinic.id}/staff`, { name: "Asha", phone: "98000 22222", role: "staff" });
    expect(added.html).toContain("Asha is added");
    expect(added.html).toContain("https://wa.me/919800022222?text=");
    const link = /(http:\/\/localhost:3000\/dashboard\/[^<]+\/setup\/[A-Za-z0-9_-]+)/.exec(added.html)![1];

    const asha = browser(base);
    const path = new URL(link).pathname;
    await asha.get(path);
    const done = await asha.post(path, { password: "Asha-pass-99", confirm: "Asha-pass-99" }, false);
    expect(done.html).toContain("Asha");
    expect(done.html).not.toContain(">Staff</a>");
    expect((await asha.get(`/dashboard/${s.clinic.id}/staff`)).status).toBe(403);
  });

  it("records who did what", async () => {
    const s = setup();
    const base = await start(s);
    const { b } = await ownerSignedIn(s, base);
    getOrCreatePatient(s.db, s.clinic.id, "919811111111", "Amit");
    touchInbound(s.db, s.clinic.id, "919811111111", NOW);
    const appt = insertAppointment(s.db, { clinic_id: s.clinic.id, wa_id: "919811111111", patient_name: "Amit", date: "2026-12-16", time: "17:00", start_at: NOW + 6 * 3600_000, reason: "" }, NOW);

    await b.get(`/dashboard/${s.clinic.id}`);
    await b.post(`/dashboard/${s.clinic.id}/appointments/${appt.id}/status`, { status: "no_show", date: "2026-12-16" });
    await b.post(`/dashboard/${s.clinic.id}/chat/919811111111/reply`, { text: "Doctor will call you" });
    const staff = await b.get(`/dashboard/${s.clinic.id}/staff`);
    expect(staff.html).toContain("Dr Priya</b> · Marked No-show");
    expect(staff.html).toContain("Dr Priya</b> · Replied");
    expect(s.sender.items.map((i) => i.text)).toContain("Doctor will call you");
  });

  it("removing a person signs them out at once", async () => {
    const s = setup();
    const base = await start(s);
    const { b } = await ownerSignedIn(s, base);
    const r = addStaff(s.db, s.clinic.id, { phone: "9800022222", name: "Asha", role: "staff" });
    if (!r.ok) throw new Error(r.error);
    const asha = browser(base);
    await asha.get(`/dashboard/${s.clinic.id}/setup/${r.setupToken}`);
    await asha.post(`/dashboard/${s.clinic.id}/setup/${r.setupToken}`, { password: "Asha-pass-99", confirm: "Asha-pass-99" }, false);

    await b.get(`/dashboard/${s.clinic.id}/staff`);
    await b.post(`/dashboard/${s.clinic.id}/staff/${r.user.id}/remove`, {});
    expect((await asha.get(`/dashboard/${s.clinic.id}`)).url).toContain("/login");
  });

  it("rejects weak or mismatched passwords on the setup page", async () => {
    const s = setup();
    const base = await start(s);
    const r = addStaff(s.db, s.clinic.id, { phone: "9800011111", name: "Dr Priya", role: "owner" });
    if (!r.ok) throw new Error(r.error);
    const b = browser(base);
    const short = await b.post(`/dashboard/${s.clinic.id}/setup/${r.setupToken}`, { password: "abc", confirm: "abc" }, false);
    expect(short.status).toBe(400);
    const differ = await b.post(`/dashboard/${s.clinic.id}/setup/${r.setupToken}`, { password: PASSWORD, confirm: "Other-pass-1" }, false);
    expect(differ.html).toContain("different");
  });
});
