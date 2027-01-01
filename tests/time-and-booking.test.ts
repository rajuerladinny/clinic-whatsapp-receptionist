import { describe, expect, it } from "vitest";
import { availableSlots, bookAppointment, cancelForPatient } from "../src/booking.js";
import { friendly, localParts, localToUtc } from "../src/time.js";
import { NOW, setup } from "./helpers.js";

describe("time helpers", () => {
  it("converts IST to UTC and back", () => {
    const utc = localToUtc("2026-12-16", "10:30", "Asia/Kolkata");
    expect(new Date(utc).toISOString()).toBe("2026-12-16T05:00:00.000Z");
    expect(localParts(utc, "Asia/Kolkata")).toMatchObject({ date: "2026-12-16", time: "10:30", weekday: "wed" });
  });
  it("formats friendly labels", () => {
    expect(friendly("2026-12-16", "17:15")).toBe("Wed, 16 Dec, 5:15 PM");
  });
});

describe("slots and booking", () => {
  it("skips past times and closed days", () => {
    const { db, clinic } = setup();
    const today = availableSlots(db, clinic, "2026-12-16", NOW);
    expect(today.open && today.slots[0]).toBe("11:30"); // now 11:00 + 30 min notice
    expect(today.open && today.slots).toContain("17:00");
    expect(availableSlots(db, clinic, "2026-12-20", NOW)).toMatchObject({ open: false }); // Sunday
    expect(availableSlots(db, clinic, "2026-12-25", NOW)).toMatchObject({ open: false }); // holiday
    expect(availableSlots(db, clinic, "2026-12-15", NOW)).toMatchObject({ open: false }); // past
    expect(availableSlots(db, clinic, "2027-02-01", NOW)).toMatchObject({ open: false }); // too far
  });

  it("books a free slot once and then hides it", () => {
    const { db, clinic } = setup();
    const r = bookAppointment(db, clinic, "919811111111", { patientName: "Amit", date: "2026-12-17", time: "10:00", reason: "tooth pain" }, NOW);
    expect(r.ok).toBe(true);
    const again = bookAppointment(db, clinic, "919822222222", { patientName: "Neha", date: "2026-12-17", time: "10:00", reason: "" }, NOW);
    expect(again).toMatchObject({ ok: false });
    const slots = availableSlots(db, clinic, "2026-12-17", NOW);
    expect(slots.open && slots.slots).not.toContain("10:00");
  });

  it("blocks the same patient booking twice on one day", () => {
    const { db, clinic } = setup();
    bookAppointment(db, clinic, "919811111111", { patientName: "Amit", date: "2026-12-17", time: "10:00", reason: "" }, NOW);
    const r = bookAppointment(db, clinic, "919811111111", { patientName: "amit", date: "2026-12-17", time: "11:00", reason: "" }, NOW);
    expect(r.ok).toBe(false);
  });

  it("only lets a patient cancel their own appointment", () => {
    const { db, clinic } = setup();
    const r = bookAppointment(db, clinic, "919811111111", { patientName: "Amit", date: "2026-12-17", time: "10:00", reason: "" }, NOW);
    if (!r.ok) throw new Error(r.error);
    expect(cancelForPatient(db, clinic.id, "919899999999", r.appointment.id).ok).toBe(false);
    expect(cancelForPatient(db, clinic.id, "919811111111", r.appointment.id).ok).toBe(true);
  });
});

describe("calendar validation", () => {
  it.each(["2027-02-29", "2027-04-31", "2027-13-01", "2027-02-00"])("rejects %s before offering or booking", (date) => {
    const { db, clinic } = setup();
    const now = localToUtc(date.startsWith("2027-04") ? "2027-04-27" : "2027-02-24", "09:00", clinic.timezone);
    expect(availableSlots(db, clinic, date, now)).toMatchObject({ open: false, reason: expect.stringContaining("Invalid date") });
    expect(bookAppointment(db, clinic, "919811111111", { patientName: "Amit", date, time: "10:00", reason: "" }, now))
      .toMatchObject({ ok: false, error: expect.stringContaining("Invalid date") });
  });

  it("accepts a valid leap day", () => {
    const { db, clinic } = setup();
    const now = localToUtc("2028-02-24", "09:00", clinic.timezone);
    expect(bookAppointment(db, clinic, "919811111111",
      { patientName: "Amit", date: "2028-02-29", time: "10:00", reason: "" }, now).ok).toBe(true);
  });

  it("counts legacy invalid dates against the real slot without modifying the old record", () => {
    const { db, clinic } = setup();
    const now = localToUtc("2027-02-24", "09:00", clinic.timezone);
    const visit = { patientName: "Amit", date: "2027-03-01", time: "10:00", reason: "" };
    expect(bookAppointment(db, clinic, "919811111111", visit, now).ok).toBe(true);
    db.prepare("UPDATE appointments SET date = '2027-02-29'").run();
    const free = availableSlots(db, clinic, visit.date, now);
    expect(free.open && free.slots).not.toContain(visit.time);
    expect(bookAppointment(db, clinic, "919822222222", visit, now).ok).toBe(false);
    expect(db.prepare("SELECT date FROM appointments").all()).toEqual([{ date: "2027-02-29" }]);
  });
});

it("reserves both inconsistent times and counts each normal visit only once", () => {
  const { db, clinic } = setup([], { patientsPerSlot: 2 });
  const visit = { patientName: "Amit", date: "2026-12-17", time: "10:00", reason: "" };
  expect(bookAppointment(db, clinic, "919811111111", visit, NOW).ok).toBe(true);
  db.exec("UPDATE appointments SET time = '11:00'");
  for (const time of ["10:00", "11:00"]) {
    expect(bookAppointment(db, clinic, "919822222222", { ...visit, patientName: "Neha " + time, time }, NOW).ok).toBe(true);
    expect(bookAppointment(db, clinic, "919833333333", { ...visit, time }, NOW).ok).toBe(false);
  }
  expect(bookAppointment(db, clinic, "919822222222", { ...visit, time: "12:00" }, NOW).ok).toBe(true);
  expect(bookAppointment(db, clinic, "919833333333", { ...visit, time: "12:00" }, NOW).ok).toBe(true);
});
