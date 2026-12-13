import type { ClinicProfile } from "./clinic.js";
import {
  type Appointment, type Db, bookedTimesOn, countBookedAt, getAppointment, insertAppointment,
  setAppointmentStatus, upcomingForPatient,
} from "./db.js";
import { addDays, fromMinutes, localParts, localToUtc, toMinutes, weekdayOf } from "./time.js";

// Patients cannot book a slot that starts sooner than this.
const MIN_NOTICE_MS = 30 * 60 * 1000;

export type SlotResult =
  | { open: true; date: string; slots: string[] }
  | { open: false; date: string; reason: string };

export function availableSlots(db: Db, clinic: ClinicProfile, date: string, now = Date.now()): SlotResult {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) {
    return { open: false, date, reason: "Invalid date. Use YYYY-MM-DD." };
  }
  const today = localParts(now, clinic.timezone).date;
  if (date < today) return { open: false, date, reason: "That date is in the past." };
  if (date > addDays(today, clinic.bookingDaysAhead)) {
    return { open: false, date, reason: `Bookings open only ${clinic.bookingDaysAhead} days ahead.` };
  }
  if (clinic.holidays.includes(date)) return { open: false, date, reason: "Clinic is closed (holiday)." };
  const ranges = clinic.hours[weekdayOf(date)];
  if (ranges.length === 0) return { open: false, date, reason: "Clinic is closed on this day." };

  const booked = bookedTimesOn(db, clinic.id, date);
  const slots: string[] = [];
  for (const [start, end] of ranges) {
    for (let m = toMinutes(start); m + clinic.slotMinutes <= toMinutes(end); m += clinic.slotMinutes) {
      const t = fromMinutes(m);
      if (localToUtc(date, t, clinic.timezone) < now + MIN_NOTICE_MS) continue;
      if ((booked.get(t) ?? 0) >= clinic.patientsPerSlot) continue;
      slots.push(t);
    }
  }
  if (slots.length === 0) return { open: false, date, reason: "No free slots left on this day." };
  return { open: true, date, slots };
}

export type BookResult = { ok: true; appointment: Appointment } | { ok: false; error: string };

export function bookAppointment(
  db: Db,
  clinic: ClinicProfile,
  waId: string,
  input: { patientName: string; date: string; time: string; reason: string },
  now = Date.now(),
): BookResult {
  const name = input.patientName.trim().slice(0, 80);
  if (!name) return { ok: false, error: "Patient name is required. Ask the patient for it." };
  return db.transaction((): BookResult => {
    const slots = availableSlots(db, clinic, input.date, now);
    if (!slots.open) return { ok: false, error: slots.reason };
    if (!slots.slots.includes(input.time)) {
      return { ok: false, error: `${input.time} is not free on ${input.date}. Free slots: ${slots.slots.join(", ")}` };
    }
    const sameDay = upcomingForPatient(db, clinic.id, waId, now).find(
      (a) => a.date === input.date && a.patient_name.toLowerCase() === name.toLowerCase(),
    );
    if (sameDay) {
      return {
        ok: false,
        error: `${name} already has appointment #${sameDay.id} at ${sameDay.time} that day. Ask if they want to reschedule it instead.`,
      };
    }
    if (countBookedAt(db, clinic.id, input.date, input.time) >= clinic.patientsPerSlot) {
      return { ok: false, error: "That slot was just taken. Offer another time." };
    }
    const appointment = insertAppointment(db, {
      clinic_id: clinic.id,
      wa_id: waId,
      patient_name: name,
      date: input.date,
      time: input.time,
      start_at: localToUtc(input.date, input.time, clinic.timezone),
      reason: input.reason.trim().slice(0, 200),
    }, now);
    return { ok: true, appointment };
  })();
}

/** Cancel an appointment, but only one that belongs to this WhatsApp number. */
export function cancelForPatient(db: Db, clinicId: string, waId: string, id: number): { ok: boolean; error?: string } {
  const a = getAppointment(db, id);
  if (!a || a.clinic_id !== clinicId || a.wa_id !== waId) return { ok: false, error: "No such appointment for this patient." };
  if (a.status === "cancelled") return { ok: false, error: "Already cancelled." };
  if (a.status === "attended" || a.status === "no_show") return { ok: false, error: "This appointment is already over." };
  setAppointmentStatus(db, id, "cancelled");
  return { ok: true };
}
