// One calendar per doctor. A one-doctor clinic has a single calendar with the id "" built from
// the clinic's own hours and slot settings, so everything works the same with or without doctors.
import type { ClinicProfile } from "./clinic.js";

export interface Doctor {
  id: string;
  name: string;
  speciality: string;
  hours: ClinicProfile["hours"];
  /** Clinic holidays plus this doctor's own days off. */
  closedDays: string[];
  daysOff: string[];
  slotMinutes: number;
  patientsPerSlot: number;
}

export function multiDoctor(clinic: ClinicProfile): boolean {
  return clinic.doctors.length > 1;
}

export function doctorsOf(clinic: ClinicProfile): Doctor[] {
  if (!multiDoctor(clinic)) {
    return [{
      id: "", name: clinic.doctorName, speciality: clinic.speciality, hours: clinic.hours,
      closedDays: clinic.holidays, daysOff: [], slotMinutes: clinic.slotMinutes, patientsPerSlot: clinic.patientsPerSlot,
    }];
  }
  return clinic.doctors.map((d) => ({
    id: d.id,
    name: d.name,
    speciality: d.speciality || clinic.speciality,
    hours: d.hours ?? clinic.hours,
    closedDays: [...new Set([...clinic.holidays, ...d.daysOff])],
    daysOff: d.daysOff,
    slotMinutes: d.slotMinutes ?? clinic.slotMinutes,
    patientsPerSlot: d.patientsPerSlot ?? clinic.patientsPerSlot,
  }));
}

/**
 * The doctor for an id. In a one-doctor clinic every id means the one doctor. An empty id in a
 * clinic with doctors means the first one (appointments from before doctors were added).
 */
export function findDoctor(clinic: ClinicProfile, id: string | null | undefined): Doctor | undefined {
  const all = doctorsOf(clinic);
  if (!multiDoctor(clinic)) return all[0];
  return all.find((d) => d.id === (id ?? "")) ?? (!id ? all[0] : undefined);
}

/** The appointment doctor_id values that belong to this doctor's calendar; null means every appointment. */
export function calendarIds(clinic: ClinicProfile, doctor: Doctor): string[] | null {
  if (!multiDoctor(clinic)) return null;
  return doctor.id === clinic.doctors[0].id ? [doctor.id, ""] : [doctor.id];
}

/** Name to show for an appointment's doctor ("" in a one-doctor clinic). */
export function doctorLabel(clinic: ClinicProfile, id: string | null | undefined): string {
  if (!multiDoctor(clinic)) return "";
  return findDoctor(clinic, id)?.name ?? `doctor "${id}" (no longer listed)`;
}
