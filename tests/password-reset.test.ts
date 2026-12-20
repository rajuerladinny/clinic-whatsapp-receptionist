import { describe, expect, it } from "vitest";
import {
  RESET_CODE_TRIES, addStaff, checkLogin, createResetCode, recentActivity, sessionUser, setPassword, startSession,
  staffBySetupToken, useResetCode,
} from "../src/auth.js";
import type { WhatsAppSender } from "../src/whatsapp.js";
import { NOW, setup } from "./helpers.js";
import { browser, start } from "./web.js";

const PASSWORD = "Neem-tree-42";
const NEW_PASSWORD = "Mango-season-7";

/** A clinic with one staff member who has a password. */
function clinicWithAsha() {
  const s = setup();
  const r = addStaff(s.db, s.clinic.id, { phone: "98000 22222", name: "Asha", role: "staff" });
  if (!r.ok) throw new Error(r.error);
  setPassword(s.db, r.user, PASSWORD);
  return { ...s, asha: r.user };
}

const codesSent = (s: ReturnType<typeof setup>) => s.sender.items.filter((i) => i.template?.name === "staff_login_code");

describe("reset codes", () => {
  it("a code works once, keeps the old password until a new one is set, and expires", () => {
    const s = clinicWithAsha();
    const code = createResetCode(s.db, s.asha, NOW);
    expect(code).toMatch(/^\d{6}$/);
    // Asking for a code locks nobody out.
    expect(checkLogin(s.db, s.clinic.id, "9800022222", PASSWORD)?.name).toBe("Asha");

    expect(useResetCode(s.db, s.clinic.id, "9800022222", code, NOW + 11 * 60_000)).toEqual({ ok: false, reason: "expired" });
    const fresh = createResetCode(s.db, s.asha, NOW);
    const ok = useResetCode(s.db, s.clinic.id, "98000 22222", fresh, NOW + 60_000);
    if (!ok.ok) throw new Error("code refused");
    expect(staffBySetupToken(s.db, s.clinic.id, ok.token, NOW + 60_000)?.name).toBe("Asha");
    expect(staffBySetupToken(s.db, s.clinic.id, ok.token, NOW + 17 * 60_000)).toBeUndefined();
    expect(useResetCode(s.db, s.clinic.id, "9800022222", fresh, NOW + 60_000).ok).toBe(false);
  });

  it("stops working after 5 wrong tries, and a new code replaces the old one", () => {
    const s = clinicWithAsha();
    const code = createResetCode(s.db, s.asha, NOW);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 1; i < RESET_CODE_TRIES; i++) {
      expect(useResetCode(s.db, s.clinic.id, "9800022222", wrong, NOW)).toEqual({ ok: false, reason: "wrong" });
    }
    expect(useResetCode(s.db, s.clinic.id, "9800022222", wrong, NOW)).toEqual({ ok: false, reason: "expired" });
    expect(useResetCode(s.db, s.clinic.id, "9800022222", code, NOW).ok).toBe(false);

    const first = createResetCode(s.db, s.asha, NOW);
    const second = createResetCode(s.db, s.asha, NOW);
    if (first !== second) expect(useResetCode(s.db, s.clinic.id, "9800022222", first, NOW).ok).toBe(false);
    expect(useResetCode(s.db, s.clinic.id, "9800022222", second, NOW).ok).toBe(true);
  });

  it("refuses unknown and removed numbers", () => {
    const s = clinicWithAsha();
    expect(useResetCode(s.db, s.clinic.id, "9800099999", "123456", NOW).ok).toBe(false);
    const code = createResetCode(s.db, s.asha, NOW);
    s.db.prepare("UPDATE staff_users SET active = 0 WHERE id = ?").run(s.asha.id);
    expect(useResetCode(s.db, s.clinic.id, "9800022222", code, NOW).ok).toBe(false);
  });

  it("a new password signs out every other phone", () => {
    const s = clinicWithAsha();
    const { token } = startSession(s.db, s.asha);
    setPassword(s.db, s.asha, NEW_PASSWORD);
    expect(sessionUser(s.db, s.clinic.id, token)).toBeUndefined();
  });
});

describe("forgot password pages", () => {
  it("sends a code on WhatsApp, then lets staff choose a new password and signs out the old phone", async () => {
    const s = clinicWithAsha();
    const base = await start(s);
    const oldPhone = browser(base);
    await oldPhone.post(`/dashboard/${s.clinic.id}/login`, { phone: "9800022222", password: PASSWORD }, false);
    expect((await oldPhone.get(`/dashboard/${s.clinic.id}`)).status).toBe(200);

    const b = browser(base);
    const login = await b.get(`/dashboard/${s.clinic.id}/login`);
    expect(login.html).toContain(`/dashboard/${s.clinic.id}/forgot`);
    expect((await b.get(`/dashboard/${s.clinic.id}/forgot`)).html).toContain("Send code on WhatsApp");

    const asked = await b.post(`/dashboard/${s.clinic.id}/forgot`, { phone: "98000 22222" }, false);
    expect(asked.url).toContain("/forgot/code?phone=919800022222");
    expect(asked.html).toContain("Enter the code");
    await new Promise((r) => setImmediate(r));
    const sent = codesSent(s);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("919800022222");
    const code = sent[0].template!.params[0];

    const wrong = await b.post(`/dashboard/${s.clinic.id}/forgot/code`, { phone: "919800022222", code: code === "000000" ? "111111" : "000000" }, false);
    expect(wrong.status).toBe(400);
    expect(wrong.html).toContain("not right");

    const right = await b.post(`/dashboard/${s.clinic.id}/forgot/code`, { phone: "919800022222", code }, false);
    expect(right.url).toContain("/setup/");
    expect(right.html).toContain("Namaste Asha");

    const token = right.url.split("/setup/")[1];
    const done = await b.post(`/dashboard/${s.clinic.id}/setup/${token}`, { password: NEW_PASSWORD, confirm: NEW_PASSWORD }, false);
    expect(done.url).toBe(`${base}/dashboard/${s.clinic.id}`);
    expect(done.status).toBe(200);

    expect(checkLogin(s.db, s.clinic.id, "9800022222", PASSWORD)).toBeUndefined();
    expect(checkLogin(s.db, s.clinic.id, "9800022222", NEW_PASSWORD)?.name).toBe("Asha");
    expect((await oldPhone.get(`/dashboard/${s.clinic.id}`)).url).toContain("/login");
    const actions = recentActivity(s.db, s.clinic.id).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["Asked for a password reset code", "Confirmed a password reset code", "Reset password"]));
  });

  it("answers the same for a number that is not staff, and sends nothing", async () => {
    const s = clinicWithAsha();
    const base = await start(s);
    const b = browser(base);
    const staff = await b.post(`/dashboard/${s.clinic.id}/forgot`, { phone: "9800022222" }, false);
    const stranger = await b.post(`/dashboard/${s.clinic.id}/forgot`, { phone: "9800077777" }, false);
    expect(stranger.status).toBe(staff.status);
    expect(stranger.html.replace(/77777/g, "N")).toBe(staff.html.replace(/22222/g, "N"));
    await new Promise((r) => setImmediate(r));
    expect(codesSent(s).map((i) => i.to)).toEqual(["919800022222"]);
  });

  it("limits codes to 3 a number per hour", async () => {
    const s = clinicWithAsha();
    const base = await start(s);
    const b = browser(base);
    for (let i = 0; i < 3; i++) expect((await b.post(`/dashboard/${s.clinic.id}/forgot`, { phone: "9800022222" }, false)).status).toBe(200);
    const fourth = await b.post(`/dashboard/${s.clinic.id}/forgot`, { phone: "9800022222" }, false);
    expect(fourth.status).toBe(429);
    await new Promise((r) => setImmediate(r));
    expect(codesSent(s)).toHaveLength(3);
  });

  it("logs a code that WhatsApp would not send", async () => {
    const s = clinicWithAsha();
    const failing: WhatsAppSender = { ...s.sender, sendText: s.sender.sendText.bind(s.sender), sendButtons: s.sender.sendButtons.bind(s.sender), sendTemplate: s.sender.sendTemplate.bind(s.sender), sendAuthCode: async () => { throw new Error("template not approved"); } };
    const errors: string[] = [];
    const orig = console.error;
    console.error = (m: string) => errors.push(m);
    try {
      const base = await start({ ...s, ctx: { ...s.ctx, sender: failing } });
      const res = await browser(base).post(`/dashboard/${s.clinic.id}/forgot`, { phone: "9800022222" }, false);
      expect(res.html).toContain("Enter the code");
      await new Promise((r) => setTimeout(r, 10));
    } finally { console.error = orig; }
    expect(errors.join(" ")).toContain("template not approved");
    expect(recentActivity(s.db, s.clinic.id).map((a) => a.action)).toContain("Password reset code could not be sent");
  });

  it("tells clinics without sign-ins to use their dashboard link", async () => {
    const s = setup();
    const base = await start(s);
    expect((await browser(base).get(`/dashboard/${s.clinic.id}/forgot`)).html).toContain("no sign-ins yet");
  });
});
