import { describe, expect, it, vi } from "vitest";
import { bookAppointment, rescheduleAppointment } from "../src/booking.js";
import { openHandovers, getAppointment, setAppointmentStatus, touchInbound, getOrCreatePatient } from "../src/db.js";
import { handleEvent } from "../src/handler.js";
import { runScheduler } from "../src/scheduler.js";
import { localToUtc } from "../src/time.js";
import { WhatsAppSendError } from "../src/whatsapp.js";
import { browser, start } from "./web.js";
import { NOW, setup, textEvent } from "./helpers.js";

const P = "919811111111";
const at = (date: string, time: string) => localToUtc(date, time, "Asia/Kolkata");

function bookTomorrow(s: ReturnType<typeof setup>, time = "10:00", name = "Amit") {
  getOrCreatePatient(s.db, s.clinic.id, P, "Amit");
  const r = bookAppointment(s.db, s.clinic, P, { patientName: name, date: "2026-12-17", time, reason: "" }, NOW);
  if (!r.ok) throw new Error(r.error);
  return r.appointment;
}

describe("reminders", () => {
  it("sends a template reminder the evening before when the chat window is closed", async () => {
    const s = setup();
    const appt = bookTomorrow(s);
    await runScheduler(s.ctx, at("2026-12-16", "18:59"));
    expect(s.sender.items).toHaveLength(0);
    await runScheduler(s.ctx, at("2026-12-16", "19:00"));
    expect(s.sender.items).toHaveLength(1);
    expect(s.sender.items[0]).toMatchObject({ kind: "template", template: { name: "appointment_reminder", payloads: [`CONFIRM:${appt.id}`, `RESCHEDULE:${appt.id}`] } });
    await runScheduler(s.ctx, at("2026-12-16", "19:05"));
    expect(s.sender.items).toHaveLength(1); // only once
  });

  it("uses free buttons instead of a template when the patient wrote recently", async () => {
    const s = setup();
    bookTomorrow(s);
    touchInbound(s.db, s.clinic.id, P, at("2026-12-16", "12:00"));
    await runScheduler(s.ctx, at("2026-12-16", "19:00"));
    expect(s.sender.items[0].kind).toBe("buttons");
  });

  it("sends the 2-hour reminder and skips cancelled appointments", async () => {
    const s = setup();
    const a = bookTomorrow(s, "10:00");
    const b = bookTomorrow(s, "11:00", "Sunita");
    setAppointmentStatus(s.db, b.id, "cancelled");
    await runScheduler(s.ctx, at("2026-12-17", "08:00"));
    const toP = s.sender.items.filter((i) => i.to === P);
    expect(toP).toHaveLength(1); // 2-hour reminder for appointment a only; missed evening slot is not sent late
    expect(getAppointment(s.db, a.id)!.short_reminder_sent).toBe(1);
    expect(getAppointment(s.db, b.id)!.short_reminder_sent).toBe(0);
  });

  it("confirm button marks the appointment confirmed", async () => {
    const s = setup();
    const appt = bookTomorrow(s);
    await handleEvent(s.ctx, textEvent(s.clinic, P, "Confirm", { type: "button", buttonPayload: `CONFIRM:${appt.id}` }));
    expect(getAppointment(s.db, appt.id)!.status).toBe("confirmed");
    expect(s.sender.items.at(-1)!.text).toContain("confirm");
  });

  it("another number cannot confirm someone else's appointment", async () => {
    const s = setup([{ text: "?" }]);
    const appt = bookTomorrow(s);
    await handleEvent(s.ctx, textEvent(s.clinic, "919800001111", "Confirm", { type: "button", buttonPayload: `CONFIRM:${appt.id}` }));
    expect(getAppointment(s.db, appt.id)!.status).toBe("booked");
  });
});

describe("daily summary", () => {
  it("sends once per night to staff with the day's numbers", async () => {
    const s = setup([{ text: "hi" }]);
    await handleEvent(s.ctx, textEvent(s.clinic, P, "hello"));
    bookTomorrow(s);
    s.sender.items.length = 0;
    await runScheduler(s.ctx, at("2026-12-16", "21:00"));
    await runScheduler(s.ctx, at("2026-12-16", "21:30"));
    const summaries = s.sender.items.filter((i) => i.template?.name === "daily_summary");
    expect(summaries).toHaveLength(1);
    expect(summaries[0].to).toBe("919800000000");
    // date, enquiries, bookings made, today's appts, no-shows, needs attention, tomorrow, link
    expect(summaries[0].template!.params[0]).toBe("Wed 16 Dec");
    expect(summaries[0].template!.params.slice(1, 7)).toEqual(["1", "1", "0", "0", "0", "1"]);
  });
});

describe("reminder delivery failures", () => {
  const evening = at("2026-12-16", "19:00");
  const morning = at("2026-12-17", "08:00");

  it("retries a rejected evening template and stops after acceptance", async () => {
    const s = setup();
    const a = bookTomorrow(s);
    const send = vi.spyOn(s.sender, "sendTemplate").mockRejectedValueOnce(new Error("temporary"));
    await runScheduler(s.ctx, evening);
    expect(getAppointment(s.db, a.id)).toMatchObject({ evening_reminder_sent: 0, evening_reminder_state: "retrying" });
    await runScheduler(s.ctx, evening + 60_000);
    await runScheduler(s.ctx, evening + 120_000);
    expect(getAppointment(s.db, a.id)).toMatchObject({ evening_reminder_sent: 1, evening_reminder_state: "accepted" });
    expect(send).toHaveBeenCalledTimes(2);
    expect(s.sender.items).toHaveLength(1);
    expect(openHandovers(s.db, s.clinic.id)).toHaveLength(0);
  });

  it("limits failed button sends and shows staff a single handover", async () => {
    const s = setup();
    const a = bookTomorrow(s);
    touchInbound(s.db, s.clinic.id, P, morning - 60_000);
    const send = vi.spyOn(s.sender, "sendButtons").mockRejectedValue(new Error("offline"));
    for (let i = 0; i < 6; i++) await runScheduler(s.ctx, morning + i * 60_000);
    expect(send).toHaveBeenCalledTimes(3);
    expect(getAppointment(s.db, a.id)?.short_reminder_sent).toBe(0);
    expect(openHandovers(s.db, s.clinic.id)).toMatchObject([{ wa_id: P, reason: expect.stringContaining("reminder") }]);
  });

  it("never retries a cancelled visit or marks a late booking sent", async () => {
    const s = setup();
    const a = bookTomorrow(s);
    const send = vi.spyOn(s.sender, "sendTemplate").mockRejectedValueOnce(new Error("offline"));
    await runScheduler(s.ctx, evening);
    setAppointmentStatus(s.db, a.id, "cancelled");
    await runScheduler(s.ctx, evening + 60_000);
    const late = bookAppointment(s.db, s.clinic, P,
      { patientName: "Amit", date: "2026-12-17", time: "10:00", reason: "" }, morning);
    if (!late.ok) throw new Error(late.error);
    await runScheduler(s.ctx, morning + 60_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(getAppointment(s.db, late.appointment.id)).toMatchObject({ short_reminder_sent: 0, short_reminder_state: "skipped" });
  });
});

describe("reminder windows and staff action", () => {
  const evening = at("2026-12-16", "19:00");

  it("does not send two reminders during overlapping scheduler runs", async () => {
    const s = setup();
    bookTomorrow(s);
    await Promise.all([runScheduler(s.ctx, evening), runScheduler(s.ctx, evening)]);
    expect(s.sender.items).toHaveLength(1);
  });

  it("uses the new time of booking for the minimum reminder lead after a move", async () => {
    const s = setup();
    const visit = bookTomorrow(s, "12:00");
    const now = at("2026-12-17", "08:30");
    const move = rescheduleAppointment(s.db, s.clinic, P, visit.id, { date: visit.date, time: "10:00" }, now);
    expect(move).toMatchObject({ ok: true, appointment: { created_at: NOW, moved_at: now } });
    await runScheduler(s.ctx, now);
    expect(s.sender.items).toHaveLength(0);
    expect(getAppointment(s.db, visit.id)?.short_reminder_state).toBe("skipped");
  });

  it("escalates a permanent rejection immediately, with no automatic resend", async () => {
    const s = setup();
    const visit = bookTomorrow(s);
    const send = vi.spyOn(s.sender, "sendTemplate").mockRejectedValue(new WhatsAppSendError(400, "bad template"));
    await runScheduler(s.ctx, evening);
    await runScheduler(s.ctx, evening + 60_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(getAppointment(s.db, visit.id)).toMatchObject({ evening_reminder_state: "failed", evening_reminder_sent: 0 });
    const page = await browser(await start(s)).get(`/dashboard/${s.clinic.id}?k=${s.clinic.dashboardKey}`);
    expect(page.html).toContain("Please contact the patient");
    expect(page.html).toContain("Open chat");
  });

  it("does not retry after the visit starts", async () => {
    const s = setup();
    const visit = bookTomorrow(s);
    const send = vi.spyOn(s.sender, "sendTemplate").mockRejectedValue(new Error("busy"));
    await runScheduler(s.ctx, visit.start_at - 60_000);
    await runScheduler(s.ctx, visit.start_at);
    expect(send).toHaveBeenCalledTimes(1);
    expect(getAppointment(s.db, visit.id)?.short_reminder_state).toBe("failed");
    expect(openHandovers(s.db, s.clinic.id)).toHaveLength(1);
  });

  it("flags inconsistent appointments on the dashboard and suppresses misleading reminders", async () => {
    const s = setup();
    const visit = bookTomorrow(s);
    s.db.prepare("UPDATE appointments SET time = '11:00' WHERE id = ?").run(visit.id);
    await runScheduler(s.ctx, evening);
    expect(s.sender.items).toHaveLength(0);
    const page = await browser(await start(s)).get(`/dashboard/${s.clinic.id}?k=${s.clinic.dashboardKey}&date=2027-13-01`);
    expect(page.status).toBe(200);
    expect(page.html).toContain("Recorded as 2026-12-17 11:00, but scheduled for 2026-12-17 10:00");
  });

  it("keeps acceptance distinct from a later failed delivery without sending again", async () => {
    const s = setup();
    const visit = bookTomorrow(s);
    await runScheduler(s.ctx, evening);
    const receipt = { kind: "failed" as const, phoneNumberId: s.clinic.phoneNumberId, to: P,
      id: "failed:test", timestamp: evening, code: "132001", title: "Delivery failed" };
    await handleEvent(s.ctx, receipt);
    await handleEvent(s.ctx, receipt);
    await runScheduler(s.ctx, evening + 60_000);
    expect(s.sender.items).toHaveLength(1);
    expect(getAppointment(s.db, visit.id)?.evening_reminder_state).toBe("accepted");
    expect(openHandovers(s.db, s.clinic.id)).toMatchObject([{ reason: expect.stringContaining("Please call") }]);
  });
});

describe("summary retries by recipient", () => {
  const night = at("2026-12-16", "21:00");
  const staffPhones = ["919800000001", "919800000002"];

  it("retries only the rejected recipient and never repeats a successful send", async () => {
    const s = setup([], { staffPhones });
    const send = vi.spyOn(s.sender, "sendTemplate").mockRejectedValueOnce(new WhatsAppSendError(429, "busy"));
    for (let i = 0; i < 4; i++) await runScheduler(s.ctx, night + i * 60_000);
    expect(send.mock.calls.map(c => c[1])).toEqual([...staffPhones, staffPhones[0]]);
    expect(s.sender.items.map(x => x.to).sort()).toEqual(staffPhones);
  });

  it("reports the affected staff number and stops retrying at midnight", async () => {
    const s = setup([], { staffPhones });
    const late = at("2026-12-16", "23:59");
    s.setNow(late + 60_000);
    const send = vi.spyOn(s.sender, "sendTemplate").mockRejectedValueOnce(new Error("down"));
    await runScheduler(s.ctx, late);
    await runScheduler(s.ctx, late + 60_000);
    expect(send).toHaveBeenCalledTimes(2);
    const page = await browser(await start(s)).get(`/dashboard/${s.clinic.id}?k=${s.clinic.dashboardKey}`);
    expect(page.html).toContain("Staff number ending 0001");
    expect(page.html).not.toContain("Staff number ending 0002");
  });

  it("respects a summary already claimed before the database upgrade", async () => {
    const s = setup();
    s.db.prepare("INSERT INTO summaries_sent VALUES (?, ?)").run(s.clinic.id, "2026-12-16");
    await runScheduler(s.ctx, night);
    expect(s.sender.items).toHaveLength(0);
  });
});
