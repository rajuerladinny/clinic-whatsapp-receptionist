import { describe, expect, it } from "vitest";
import { bookAppointment } from "../src/booking.js";
import { getAppointment, setAppointmentStatus, touchInbound, getOrCreatePatient } from "../src/db.js";
import { handleEvent } from "../src/handler.js";
import { runScheduler } from "../src/scheduler.js";
import { localToUtc } from "../src/time.js";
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
