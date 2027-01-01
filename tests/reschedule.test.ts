import { describe, expect, it, vi } from "vitest";
import { toolsFor } from "../src/ai.js";
import { availableSlots, bookAppointment, rescheduleAppointment } from "../src/booking.js";
import { getAppointment, setAppointmentStatus, upcomingForPatient } from "../src/db.js";
import { handleEvent } from "../src/handler.js";
import { runScheduler } from "../src/scheduler.js";
import { localToUtc } from "../src/time.js";
import { NOW, setup, textEvent } from "./helpers.js";

const P = "919811111111";
const date = "2026-12-17";
const visit = { patientName: "Amit", date, time: "10:00", reason: "check-up" };
const target = { date, time: "11:00" };

function booked() {
  const s = setup();
  const result = bookAppointment(s.db, s.clinic, P, visit, NOW);
  if (!result.ok) throw new Error(result.error);
  return { ...s, original: result.appointment };
}

describe("reschedule appointment", () => {
  it("moves a visit through the receptionist without cancelling or duplicating it", async () => {
    const s = setup([
      { tools: [{ name: "reschedule_appointment", input: { appointment_id: 1, ...target } }] },
      { text: "Moved to 11 am." },
    ]);
    expect(toolsFor(s.clinic).map(t => t.name)).toContain("reschedule_appointment");
    bookAppointment(s.db, s.clinic, P, visit, NOW);
    await handleEvent(s.ctx, textEvent(s.clinic, P, "11 am instead", { buttonPayload: "RESCHEDULE:1" }));
    expect(upcomingForPatient(s.db, s.clinic.id, P, NOW)).toMatchObject([
      { id: 1, ...target, start_at: localToUtc(date, "11:00", s.clinic.timezone), reason: visit.reason },
    ]);
    const free = availableSlots(s.db, s.clinic, date, NOW);
    expect(free.open && free.slots).toContain("10:00");
    expect(free.open && free.slots).not.toContain("11:00");
  });

  it("resets reminders on a move, but preserves the new reminder on replay", async () => {
    const { db, clinic, ctx, original } = booked();
    const evening = localToUtc("2026-12-16", "19:00", clinic.timezone);
    await runScheduler(ctx, evening);
    expect(getAppointment(db, original.id)?.evening_reminder_sent).toBe(1);
    const move = () => rescheduleAppointment(db, clinic, P, original.id, target, evening);
    expect(move()).toMatchObject({ ok: true, appointment: { evening_reminder_sent: 0 } });
    await runScheduler(ctx, evening + 60_000);
    expect(move()).toMatchObject({ ok: true, appointment: { evening_reminder_sent: 1 } });
    expect(upcomingForPatient(db, clinic.id, P, NOW)).toHaveLength(1);
  });

  it("ignores the old button and accepts confirmation for the new time", async () => {
    const { ctx, db, clinic, original, sender } = booked();
    const evening = localToUtc("2026-12-16", "19:00", clinic.timezone);
    await runScheduler(ctx, evening);
    expect(rescheduleAppointment(db, clinic, P, original.id, target, evening).ok).toBe(true);
    await runScheduler(ctx, evening + 60_000);
    const buttons = sender.items.map(item => item.template!.payloads![0]);
    expect(buttons).toEqual(["CONFIRM:1", "CONFIRM:1:1"]);
    const tap = (buttonPayload: string) => handleEvent(ctx, textEvent(clinic, P, "confirm", { buttonPayload }));
    await tap(buttons[0]);
    expect(getAppointment(db, original.id)?.status).toBe("booked");
    await tap(buttons[1]);
    expect(getAppointment(db, original.id)?.status).toBe("confirmed");
  });

  it("an in-flight provider response cannot mark the new time as notified", async () => {
    const { ctx, db, clinic, original, sender } = booked();
    const evening = localToUtc("2026-12-16", "19:00", clinic.timezone);
    vi.spyOn(sender, "sendTemplate").mockImplementationOnce(async () => {
      rescheduleAppointment(db, clinic, P, original.id, target, evening);
    });
    await runScheduler(ctx, evening);
    expect(getAppointment(db, original.id)).toMatchObject({ time: "11:00", evening_reminder_sent: 0 });
    await runScheduler(ctx, evening + 60_000);
    expect(getAppointment(db, original.id)?.evening_reminder_sent).toBe(1);
  });

  it("leaves the old visit intact for invalid, occupied, or duplicate destinations", () => {
    const { db, clinic, original } = booked();
    bookAppointment(db, clinic, "919822222222", { ...visit, ...target }, NOW);
    bookAppointment(db, clinic, P, { ...visit, date: "2026-12-18" }, NOW);
    for (const day of [date, "2026-12-18", "2026-12-20", "2026-11-31"]) {
      expect(rescheduleAppointment(db, clinic, P, original.id, { ...target, date: day }, NOW).ok).toBe(false);
      expect(getAppointment(db, original.id)).toEqual(original);
    }
  });

  it("checks phone, clinic, active status and original start time", () => {
    const { db, clinic, original } = booked();
    expect(rescheduleAppointment(db, clinic, "919822222222", original.id, target, NOW).ok).toBe(false);
    expect(rescheduleAppointment(db, { ...clinic, id: "other" }, P, original.id, target, NOW).ok).toBe(false);
    expect(rescheduleAppointment(db, clinic, P, original.id, target, original.start_at + 1).ok).toBe(false);
    for (const status of ["attended", "no_show", "cancelled"] as const) {
      setAppointmentStatus(db, original.id, status);
      expect(rescheduleAppointment(db, clinic, P, original.id, target, NOW).ok).toBe(false);
      expect(getAppointment(db, original.id)).toMatchObject({ status, time: visit.time });
    }
  });
});
