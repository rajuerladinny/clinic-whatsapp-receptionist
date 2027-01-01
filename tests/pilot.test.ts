import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { addStaff, setPassword, startSession, type StaffUser } from "../src/auth.js";
import { bookAppointment } from "../src/booking.js";
import { config } from "../src/config.js";
import { addHandover, addMessage, appointmentsOn, deletePatientData, getAppointment, openHandovers, resolveHandovers, setAppointmentStatus, upsertClinic } from "../src/db.js";
import { handleEvent, processInbox } from "../src/handler.js";
import { acceptEvents } from "../src/inbox.js";
import { queueText } from "../src/notifications.js";
import { INCIDENTS, incidents, pilotAction, pilotDays, pilotFor, pilotMode, pilotScore } from "../src/pilot.js";
import { profileRevision, recordAttempt, rehearsalPlan, savePreflight } from "../src/rehearsal.js";
import { runScheduler } from "../src/scheduler.js";
import { createServer } from "../src/server.js";
import { localToUtc } from "../src/time.js";
import { WhatsAppSendError } from "../src/whatsapp.js";
import { NOW, setup, textEvent } from "./helpers.js";
import { browser, start } from "./web.js";

const A = "919811111111";
const B = "919822222222";
const visit = { date: "2026-12-17", time: "10:00", patientName: "Amit", reason: "checkup" };
const book = { tools: [{ name: "book_appointment", input: { ...visit, patient_name: "Amit" } }] };
const approval = { approved: "yes", bookings: "18", missed: "2" };

function fixture(steps: Parameters<typeof setup>[0] = [], options: Parameters<typeof setup>[1] = {}) {
  const s = setup(steps, { languages: ["en"], ...options });
  const { db, clinic } = s;
  const invite = (role: "owner" | "staff") => {
    const r = addStaff(db, clinic.id, { role, name: role, phone: role === "owner" ? "9800011111" : "9800022222" });
    if (!r.ok) throw new Error(r.error);
    return r.user;
  };
  const owner = invite("owner");
  const staff = invite("staff");
  const pilot = () => pilotFor(db, clinic.id)!;
  const act = (action: string, fields = {}, who = owner, now = NOW) =>
    pilotAction(db, clinic, who, { action, revision: String(pilot()?.revision ?? 0), run: "1", ...fields }, now);
  function rehearse() {
    const id = savePreflight(db, clinic, profileRevision(db, clinic.id)!, config, [{ name: "Fake", detail: "", level: "ok" }], NOW);
    for (const step of rehearsalPlan(clinic, config).steps) {
      expect(recordAttempt(db, clinic, owner, config, {
        run: String(id), language: "en", previous: "0", step: step.id, result: "pass",
      }, NOW)).toBe(303);
    }
  }
  const begin = () => {
    rehearse();
    expect(act("start", approval)).toBe(303);
  };
  return { ...s, begin, rehearse, pilot, owner, staff, act };
}

describe("supervised pilot controls", () => {
  it("requires owner approval and current rehearsal evidence, leaving other clinics unchanged", () => {
    const s = fixture();
    const { clinic, db, act } = s;
    expect(act("start", approval)).toBe(409);
    s.rehearse();
    expect(act("start", approval, s.staff)).toBe(403);
    expect(act("start")).toBe(409);
    expect(act("start", { ...approval, bookings: "-1" })).toBe(400);
    expect(act("start", approval)).toBe(303);
    expect(act("start", approval)).toBe(409);
    expect(s.pilot()).toMatchObject({ baseline_bookings: 18, baseline_no_shows: 2 });
    const other = { ...clinic, id: "other", phoneNumberId: "other" };
    upsertClinic(db, other);
    expect(pilotMode(db, other, NOW)).toEqual({ manual: false, pilot: undefined });
    expect(pilotAction(db, other, s.owner, { action: "pause" }, NOW)).toBe(403);
    upsertClinic(db, { ...clinic, fees: "new fee" });
    expect(pilotMode(db, clinic, NOW).manual).toBe(true);
    expect(act("resume")).toBe(409);
  });

  it.each(Object.keys(INCIDENTS))("stops on %s and requires owner resolution and explicit resume", kind => {
    const s = fixture();
    s.begin();
    const { db, clinic, act, staff } = s;
    expect(act("incident", { kind }, staff)).toBe(303);
    expect(pilotMode(db, clinic, NOW).manual).toBe(true);
    expect(act("resume")).toBe(409);
    const issue = incidents(db, clinic.id)[0];
    expect(act("close", { issue: issue.id }, staff)).toBe(403);
    expect(act("close", { issue: issue.id })).toBe(303);
    expect(pilotMode(db, clinic, NOW).manual).toBe(true);
    expect(act("resume", {}, staff)).toBe(403);
    expect(act("resume", { revision: "1" })).toBe(409);
    expect(act("resume")).toBe(303);
    expect(pilotMode(db, clinic, NOW).manual).toBe(false);
  });

  it("prevents overlapping pilots and pauses on a failed rehearsal retest", () => {
    const s = fixture();
    s.begin();
    const { db, clinic, owner } = s;
    const other = { ...clinic, id: "other", phoneNumberId: "other" };
    upsertClinic(db, other);
    const otherOwner = addStaff(db, other.id, { name: "Other", role: "owner", phone: "9800033333" });
    if (!otherOwner.ok) throw new Error(otherOwner.error);
    const run = String(savePreflight(db, other, profileRevision(db, other.id)!, config, [{ name: "Fake", detail: "", level: "ok" }], NOW));
    for (const step of rehearsalPlan(other, config).steps) {
      expect(recordAttempt(db, other, otherOwner.user, config, { run, previous: "0", language: "en", step: step.id, result: "pass" }, NOW)).toBe(303);
    }
    expect(pilotAction(db, other, otherOwner.user, { action: "start", run, ...approval }, NOW)).toBe(409);
    const attempt = { run: "1", previous: "1", language: "en", step: "setup", result: "fail" };
    expect(recordAttempt(db, clinic, owner, config, attempt, NOW)).toBe(303);
    expect(s.pilot().state).toBe("paused");
    expect(s.act("resume")).toBe(409);
  });

  it("ends on the 14th local date and requires every review, issue closure and sign-off", () => {
    const s = fixture();
    s.begin();
    const { act, db, clinic } = s;
    const p = s.pilot();
    expect(p.ends_at).toBe(localToUtc("2026-12-30", "00:00", clinic.timezone));
    expect(pilotMode(db, clinic, p.ends_at - 1).manual).toBe(false);
    expect(pilotMode(db, clinic, p.ends_at).manual).toBe(true);
    expect(act("review", { day: "2026-12-17" })).toBe(400);
    const sign = () => act("sign", approval, s.owner, p.ends_at);
    expect(sign()).toBe(409);
    for (const day of pilotDays(p)) expect(act("review", { day }, s.staff, p.ends_at)).toBe(303);
    expect(act("sign", approval)).toBe(409);
    act("incident", { kind: "duplicate" });
    expect(sign()).toBe(409);
    act("close", { issue: 1 });
    addHandover(db, clinic.id, A, "urgent", "Call back", NOW);
    expect(sign()).toBe(409);
    resolveHandovers(db, clinic.id, A);
    expect(sign()).toBe(303);
    expect(s.pilot().signed_by).toBe(s.owner.id);
    expect(act("resume", {}, s.owner, p.ends_at)).toBe(409);
    expect(pilotMode(db, clinic, p.ends_at + 1).manual).toBe(true);
  });

  it("protects the dashboard forms and keeps operating costs private", async () => {
    const s = fixture();
    const base = await start(s);
    const path = "/dashboard/" + s.clinic.id + "/pilot";
    expect((await browser(base).get(path + "?k=" + s.clinic.dashboardKey)).status).toBe(403);
    const login = (user: StaffUser) => {
      setPassword(s.db, user, "Pilot-test-42");
      const b = browser(base);
      b.jar.set("staff_session", startSession(s.db, user, NOW).token);
      return b;
    };
    const owner = login(s.owner);
    const staff = login(s.staff);
    expect((await owner.get(path)).html).toContain("phone rehearsal");
    s.rehearse();
    const fields = { action: "start", run: "1", ...approval };
    expect((await owner.post(path, fields, false)).status).toBe(403);
    await staff.get(path);
    expect((await staff.post(path, fields)).status).toBe(403);
    await owner.get(path);
    const page = await owner.post(path, fields);
    expect(page.html).toContain("Pause automation");
    expect(page.html).not.toContain("Est. cost per booking");
    const operator = vi.spyOn(config.operatorPhones, "includes").mockReturnValue(true);
    try { expect((await owner.get(path)).html).toContain("Est. cost per booking"); }
    finally { operator.mockRestore(); }
    await staff.get(path);
    expect((await staff.post(path, { action: "pause" })).html).toContain("Staff handling");
    await handleEvent(s.ctx, textEvent(s.clinic, A, "Question"));
    const chat = await staff.get(`/dashboard/${s.clinic.id}/chat/${A}`);
    expect(chat.html).toContain("Routine automation is off");
    expect(chat.html).not.toContain("Hand back to bot");
  });
});

describe("staff handling", () => {
  it("blocks delayed model tools even after a quick pause and resume", async () => {
    const s = fixture([book, { text: "Booked" }]);
    s.begin();
    const original = s.ai.messages.create;
    let release!: () => void;
    const wait = new Promise<void>(r => { release = r; });
    s.ai.messages.create = async params => { await wait; return original(params); };
    const work = handleEvent(s.ctx, textEvent(s.clinic, A, "Book"));
    s.act("pause");
    s.act("resume");
    release();
    await work;
    expect(appointmentsOn(s.db, s.clinic.id, visit.date)).toHaveLength(0);
    expect(openHandovers(s.db, s.clinic.id)).toHaveLength(1);
    expect(s.sender.items.filter(i => i.to === A)).toHaveLength(0);
  });

  it("holds routine messages, queued replies and buttons, while keeping emergency and staff routing", async () => {
    const s = fixture();
    s.begin();
    const { db, ctx, clinic, sender } = s;
    bookAppointment(db, clinic, A, visit, NOW);
    queueText(db, clinic.id, A, "Stale", NOW);
    s.act("pause");
    await runScheduler(ctx);
    await handleEvent(ctx, textEvent(clinic, A, "Confirm", { buttonPayload: "CONFIRM:1" }));
    expect(getAppointment(db, 1)?.status).toBe("booked");
    expect(sender.items.filter(i => i.to === A)).toHaveLength(0);
    await handleEvent(ctx, textEvent(clinic, A, "chest pain"));
    expect(sender.items.filter(i => i.to === A).map(i => i.text)).toEqual([expect.stringContaining("108")]);
    expect(openHandovers(db, clinic.id)[0].kind).toBe("urgent");
    acceptEvents(ctx, [textEvent(clinic, B, "hello")]);
    s.act("resume");
    await processInbox(ctx);
    expect(s.ai.requests).toHaveLength(0);
    expect(openHandovers(db, clinic.id).some(h => h.wa_id === B)).toBe(true);
  });

  it("limits optional services without modifying the saved clinic", async () => {
    const s = fixture([book, { text: "Booked" }], { voiceNotes: true,
      payments: { depositRupees: 100, holdMinutes: 30, note: "test", razorpayKeyId: "key", razorpayKeySecret: "secret", razorpayWebhookSecret: "test" } });
    s.begin();
    const transcribe = vi.fn();
    s.ctx.transcriber = { transcribe };
    await handleEvent(s.ctx, textEvent(s.clinic, A, "Book"));
    expect(s.db.prepare("SELECT * FROM payments").all()).toHaveLength(0);
    await handleEvent(s.ctx, textEvent(s.clinic, B, "", { type: "audio", mediaId: "audio" }));
    expect(transcribe).not.toHaveBeenCalled();
    expect(s.clinic.payments.depositRupees).toBe(100);
    expect(JSON.stringify(s.ai.requests[0].system)).not.toContain("advance_payment");
  });
});

describe("pilot scorecard", () => {
  const evening = localToUtc("2026-12-16", "19:00", "Asia/Kolkata");
  it("counts one due reminder across retries and requires signed delivery evidence", async () => {
    const s = fixture();
    s.begin();
    const { ctx, db, clinic } = s;
    const score = () => pilotScore(db, s.pilot(), evening + 120_000);
    bookAppointment(db, clinic, A, visit, NOW);
    const send = vi.fn().mockRejectedValueOnce(new WhatsAppSendError(503, "busy")).mockResolvedValue("wamid.reminder");
    ctx.sender = Object.assign(s.sender, { sendTemplate: send });
    await runScheduler(ctx, evening);
    expect(score()).toMatchObject({ due: 1, accepted: 0, delivered: 0 });
    await runScheduler(ctx, evening + 60_000);
    expect(score()).toMatchObject({ due: 1, accepted: 1, delivered: 0 });
    const server = createServer(ctx, { appSecret: "test" }).listen(0);
    try {
      await new Promise(r => server.once("listening", r));
      const post = async (id: string, status: string, key = "test") => {
        const body = JSON.stringify({ entry: [{ changes: [{ field: "messages", value: {
          metadata: { phone_number_id: clinic.phoneNumberId }, statuses: [{ id, status, recipient_id: A }],
        } }] }] });
        const signature = "sha256=" + createHmac("sha256", key).update(body).digest("hex");
        return fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/webhook`,
          { method: "POST", body, headers: { "x-hub-signature-256": signature } });
      };
      expect((await post("wamid.reminder", "delivered", "wrong")).status).toBe(401);
      await post("wamid.reminder", "sent");
      await post("unknown", "delivered");
      expect(score().delivered).toBe(0);
      await post("wamid.reminder", "delivered");
      await post("wamid.reminder", "read");
      expect(score().delivered).toBe(1);
      expect(deletePatientData(db, clinic.id, A).pilot_reminders).toBe(1);
      expect(score().due).toBe(0);
    } finally { server.close(); }
  });

  it("keeps paused reminders visible and handles a receipt before the send returns", async () => {
    const s = fixture();
    s.begin();
    const { db, clinic, ctx } = s;
    bookAppointment(db, clinic, A, visit, NOW);
    s.act("pause");
    await runScheduler(ctx, evening);
    expect(s.sender.items).toHaveLength(0);
    expect(pilotScore(db, s.pilot(), evening)).toMatchObject({ due: 1, accepted: 0 });
    s.act("resume");
    ctx.sender = Object.assign(s.sender, { sendTemplate: async () => {
      acceptEvents(ctx, [], [{ phoneNumberId: clinic.phoneNumberId, id: "wamid.early" }]);
      return "wamid.early";
    } });
    await runScheduler(ctx, evening + 60_000);
    expect(pilotScore(db, s.pilot(), evening + 60_000)).toMatchObject({ due: 1, accepted: 1, delivered: 1 });
  });

  it("compares daily and cumulative bookings, no-shows, failed changes, incidents and first replies", async () => {
    const s = fixture([{ tools: [{ name: "cancel_appointment", input: { appointment_id: 1 } }] }, { text: "No matching visit" }]);
    s.begin();
    const { db, clinic } = s;
    bookAppointment(db, clinic, A, visit, NOW);
    await handleEvent(s.ctx, textEvent(clinic, B, "Cancel 1"));
    expect(getAppointment(db, 1)?.status).toBe("booked");
    setAppointmentStatus(db, 1, "no_show");
    addHandover(db, clinic.id, A, "unanswered", "Question", NOW);
    addMessage(db, clinic.id, A, "staff", "Reply", NOW + 180_000);
    addMessage(db, clinic.id, A, "staff", "Another reply", NOW + 200_000);
    addHandover(db, clinic.id, B, "unanswered", "More questions", NOW);
    s.act("incident", { kind: "duplicate" });
    const next = NOW + 86400000;
    const first = pilotScore(db, s.pilot(), next, "2026-12-16");
    expect(first).toMatchObject({ visits: 1, noShows: 0, changes: 1, duplicates: 1, unresolved: 2, response: 3 });
    expect(first.perBooking).toBeGreaterThan(0);
    expect(pilotScore(db, s.pilot(), next, "2026-12-17")).toMatchObject({ visits: 0, noShows: 1, perBooking: null });
    resolveHandovers(db, clinic.id, A);
    expect(pilotScore(db, s.pilot(), next)).toMatchObject({ visits: 1, noShows: 1, unresolved: 1 });
  });
});
