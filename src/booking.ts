import type { ClinicProfile } from "./clinic.js";
import {
  type Appointment, type Db, bookedTimesOn, getAppointment, insertAppointment,
  matchesCalendar, moveAppointment, paymentForAppointment, setAppointmentStatus, upcomingForPatient,
} from "./db.js";
import { type Doctor, calendarIds, findDoctor, multiDoctor } from "./doctors.js";
import { addDays, fromMinutes, isCalendarDate, localParts, localToUtc, toMinutes, weekdayOf } from "./time.js";

// Patients cannot book a slot that starts sooner than this.
const MIN_NOTICE_MS = 30 * 60 * 1000;

export type SlotResult =
  | { open: true; date: string; slots: string[]; doctor?: string }
  | { open: false; date: string; reason: string; doctor?: string };

/** The doctor a booking is for, or an error naming the doctors to choose from. */
export function pickDoctor(clinic: ClinicProfile, doctorId: string | undefined): { doctor: Doctor } | { error: string } {
  const doctor = findDoctor(clinic, doctorId);
  if (doctor && (doctorId || !multiDoctor(clinic))) return { doctor };
  const list = clinic.doctors.map((d) => `${d.id} (${d.name})`).join(", ");
  return { error: `${doctorId ? `Unknown doctor "${doctorId}"` : "Say which doctor"}. Doctors: ${list}.` };
}

export function availableSlots(db: Db, clinic: ClinicProfile, date: string, now = Date.now(), doctorId?: string): SlotResult {
  const picked = pickDoctor(clinic, doctorId);
  if ("error" in picked) return { open: false, date, reason: picked.error };
  const r = slotsFor(db, clinic, picked.doctor, date, now);
  return multiDoctor(clinic) ? { ...r, doctor: picked.doctor.name } : r;
}

function slotsFor(db: Db, clinic: ClinicProfile, doctor: Doctor, date: string, now: number): SlotResult {
  if (!isCalendarDate(date)) {
    return { open: false, date, reason: "Invalid date. Use YYYY-MM-DD." };
  }
  const today = localParts(now, clinic.timezone).date;
  if (date < today) return { open: false, date, reason: "That date is in the past." };
  if (date > addDays(today, clinic.bookingDaysAhead)) {
    return { open: false, date, reason: `Bookings open only ${clinic.bookingDaysAhead} days ahead.` };
  }
  if (clinic.holidays.includes(date)) return { open: false, date, reason: "Clinic is closed (holiday)." };
  if (doctor.daysOff.includes(date)) return { open: false, date, reason: `${doctor.name} is on leave that day.` };
  const ranges = doctor.hours[weekdayOf(date)];
  if (ranges.length === 0) {
    return { open: false, date, reason: multiDoctor(clinic) ? `${doctor.name} does not see patients on this day.` : "Clinic is closed on this day." };
  }

  const booked = bookedTimesOn(db, clinic, date,
    localToUtc(date, "00:00", clinic.timezone), localToUtc(addDays(date, 1), "00:00", clinic.timezone),
    calendarIds(clinic, doctor));
  const slots: string[] = [];
  for (const [start, end] of ranges) {
    for (let m = toMinutes(start); m + doctor.slotMinutes <= toMinutes(end); m += doctor.slotMinutes) {
      const t = fromMinutes(m);
      if (localToUtc(date, t, clinic.timezone) < now + MIN_NOTICE_MS) continue;
      if ((booked.get(t) ?? 0) >= doctor.patientsPerSlot) continue;
      slots.push(t);
    }
  }
  if (slots.length === 0) return { open: false, date, reason: "No free slots left on this day." };
  return { open: true, date, slots };
}

export type BookResult = { ok: true; appointment: Appointment } | { ok: false; error: string };

type Slot = { date: string; time: string; doctorId?: string };

export function bookAppointment(
  db: Db,
  clinic: ClinicProfile,
  waId: string,
  input: Slot & { patientName: string; reason: string },
  now = Date.now(),
): BookResult {
  return db.transaction(() => saveVisit(db, clinic, waId, input, now)).immediate();
}

/** A move never releases the original slot unless the destination is valid and free. */
export function rescheduleAppointment(
  db: Db, clinic: ClinicProfile, waId: string, id: number, target: Slot, now = Date.now(),
): BookResult {
  return db.transaction((): BookResult => {
    const old = getAppointment(db, id);
    if (!old || old.clinic_id !== clinic.id || old.wa_id !== waId) {
      return { ok: false, error: "No such appointment for this patient." };
    }
    if (old.start_at <= now || (old.status !== "booked" && old.status !== "confirmed")) {
      return { ok: false, error: "Only upcoming active appointments can be moved." };
    }
    if (!matchesCalendar(old, clinic)) {
      return { ok: false, error: "The saved visit times disagree. Ask staff to verify the original appointment." };
    }
    const doctorId = target.doctorId ?? (old.doctor_id || clinic.doctors[0]?.id);
    return saveVisit(db, clinic, waId, {
      ...target, doctorId, patientName: old.patient_name, reason: old.reason,
    }, now, old);
  }).immediate();
}

// Both operations hold the write lock while checking capacity and updating the calendar.
function saveVisit(
  db: Db, clinic: ClinicProfile, waId: string, input: Slot & { patientName: string; reason: string },
  now: number, old?: Appointment,
): BookResult {
  const name = input.patientName.trim().slice(0, 80);
  if (!name) return { ok: false, error: "Patient name is required. Ask the patient for it." };
  const picked = pickDoctor(clinic, input.doctorId);
  if ("error" in picked) return { ok: false, error: picked.error };
  const doctor = picked.doctor;
  const ids = calendarIds(clinic, doctor);
  if (old && old.date === input.date && old.time === input.time && (ids?.includes(old.doctor_id) ?? true)) {
    return { ok: true, appointment: old }; // replay, including when the slot is full
  }
  const slots = slotsFor(db, clinic, doctor, input.date, now);
  if (!slots.open) return { ok: false, error: slots.reason };
  if (!slots.slots.includes(input.time)) {
    return { ok: false, error: `${input.time} is not free on ${input.date}. Free slots: ${slots.slots.join(", ")}` };
  }
  const sameDay = upcomingForPatient(db, clinic.id, waId, now).find(
    (a) => a.id !== old?.id && a.patient_name.toLowerCase() === name.toLowerCase() &&
      (a.date === input.date || localParts(a.start_at, clinic.timezone).date === input.date) &&
      (ids?.includes(a.doctor_id) ?? true), // seeing two different doctors the same day is fine
  );
  if (sameDay) {
    return {
      ok: false,
      error: `${name} already has appointment #${sameDay.id} at ${sameDay.time} that day. Ask if they want to reschedule it instead.`,
    };
  }
  const startAt = localToUtc(input.date, input.time, clinic.timezone);
  if (old) {
    const payment = paymentForAppointment(db, old.id);
    if (payment && (payment.status === "new" || payment.status === "awaiting")) {
      // A live link describes the old date and has a fixed expiry. Never issue a second link.
      return { ok: false, error: "Deposit still pending. Keep this visit and ask staff to help with the move." };
    }
    return { ok: true, appointment: moveAppointment(db, old.id, input.date, input.time, startAt, doctor.id, now) };
  }
  const appointment = insertAppointment(db, {
    clinic_id: clinic.id,
    wa_id: waId,
    patient_name: name,
    date: input.date,
    time: input.time,
    start_at: startAt,
    reason: input.reason.trim().slice(0, 200),
    doctor_id: doctor.id,
  }, now);
  return { ok: true, appointment };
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
