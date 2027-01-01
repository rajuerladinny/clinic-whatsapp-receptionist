import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { localParts } from "./time.js";
import { ClinicProfile } from "./clinic.js";

export type Db = Database.Database;

export type Sender = "patient" | "bot" | "staff" | "system";
export type AppointmentStatus = "booked" | "confirmed" | "cancelled" | "attended" | "no_show";

export interface Patient {
  id: number;
  clinic_id: string;
  wa_id: string;
  name: string | null;
  paused_until: number;
  last_inbound_at: number;
  created_at: number;
  /** The patient's language code ("" until known). */
  language: string;
}

export interface MessageRow {
  id: number;
  clinic_id: string;
  wa_id: string;
  sender: Sender;
  body: string;
  created_at: number;
}

export type SendState = "pending" | "legacy" | SendResult;

export interface Appointment {
  id: number;
  clinic_id: string;
  wa_id: string;
  patient_name: string;
  date: string;
  time: string;
  start_at: number;
  reason: string;
  /** Which doctor's calendar ("" in a one-doctor clinic, or from before doctors were added). */
  doctor_id: string;
  status: AppointmentStatus;
  evening_reminder_sent: number;
  short_reminder_sent: number;
  schedule_version: number;
  moved_at: number | null;
  evening_reminder_state: SendState;
  short_reminder_state: SendState;
  evening_reminder_failures: number;
  short_reminder_failures: number;
  created_at: number;
}

export interface Handover {
  id: number;
  clinic_id: string;
  wa_id: string;
  kind: string;
  reason: string;
  status: "open" | "resolved";
  created_at: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS clinics (
  id TEXT PRIMARY KEY,
  phone_number_id TEXT NOT NULL UNIQUE,
  profile TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rehearsal_runs (
  id INTEGER PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  profile_revision INTEGER NOT NULL,
  host TEXT NOT NULL,
  voice_enabled INTEGER NOT NULL,
  checked_at INTEGER NOT NULL,
  warnings INTEGER NOT NULL,
  failures INTEGER NOT NULL,
  plan TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS rehearsal_clinic ON rehearsal_runs(clinic_id, id);
CREATE TABLE IF NOT EXISTS rehearsal_attempts (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES rehearsal_runs(id),
  language TEXT NOT NULL,
  step TEXT NOT NULL,
  result TEXT NOT NULL CHECK(result IN ('pass', 'fail', 'blocked')),
  staff_id INTEGER NOT NULL REFERENCES staff_users(id),
  recorded_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rehearsal_steps ON rehearsal_attempts(run_id, language, step, id);
CREATE TABLE IF NOT EXISTS pilots (
  clinic_id TEXT PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES rehearsal_runs(id),
  started_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  timezone TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('active','paused','signed')),
  revision INTEGER NOT NULL DEFAULT 1,
  baseline_bookings INTEGER,
  baseline_no_shows INTEGER,
  started_by INTEGER NOT NULL,
  signed_by INTEGER,
  signed_at INTEGER
);
CREATE TABLE IF NOT EXISTS pilot_incidents (
  id INTEGER PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  opened_by INTEGER NOT NULL,
  opened_at INTEGER NOT NULL,
  closed_by INTEGER,
  closed_at INTEGER
);
CREATE TABLE IF NOT EXISTS pilot_reviews (
  clinic_id TEXT NOT NULL,
  day TEXT NOT NULL,
  staff_id INTEGER NOT NULL,
  reviewed_at INTEGER NOT NULL,
  PRIMARY KEY (clinic_id, day)
);
CREATE TABLE IF NOT EXISTS pilot_change_failures (
  clinic_id TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pilot_reminders (
  clinic_id TEXT NOT NULL,
  appointment_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  provider_id TEXT,
  sending INTEGER NOT NULL DEFAULT 0,
  accepted INTEGER NOT NULL DEFAULT 0,
  delivered INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (clinic_id, appointment_id, version, kind)
);
CREATE INDEX IF NOT EXISTS pilot_receipts ON pilot_reminders(clinic_id, provider_id);
CREATE TABLE IF NOT EXISTS patients (
  id INTEGER PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  wa_id TEXT NOT NULL,
  name TEXT,
  paused_until INTEGER NOT NULL DEFAULT 0,
  last_inbound_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  language TEXT NOT NULL DEFAULT '',
  UNIQUE (clinic_id, wa_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  wa_id TEXT NOT NULL,
  sender TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_chat ON messages (clinic_id, wa_id, id);
CREATE TABLE IF NOT EXISTS appointments (
  id INTEGER PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  wa_id TEXT NOT NULL,
  patient_name TEXT NOT NULL,
  date TEXT NOT NULL,
  time TEXT NOT NULL,
  start_at INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'booked',
  evening_reminder_sent INTEGER NOT NULL DEFAULT 0,
  short_reminder_sent INTEGER NOT NULL DEFAULT 0,
  schedule_version INTEGER NOT NULL DEFAULT 0,
  moved_at INTEGER,
  evening_reminder_state TEXT NOT NULL DEFAULT 'pending',
  short_reminder_state TEXT NOT NULL DEFAULT 'pending',
  evening_reminder_failures INTEGER NOT NULL DEFAULT 0,
  short_reminder_failures INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  doctor_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS appointments_day ON appointments (clinic_id, date, time);
CREATE INDEX IF NOT EXISTS appointments_start ON appointments (clinic_id, start_at);
CREATE TABLE IF NOT EXISTS handovers (
  id INTEGER PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  wa_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS inbox (
  id INTEGER PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  wa_id TEXT,
  payload TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'pending',
  received_at INTEGER NOT NULL,
  UNIQUE(clinic_id, event_id)
);
CREATE INDEX IF NOT EXISTS inbox_pending ON inbox(clinic_id, wa_id, priority DESC, id) WHERE state = 'pending';
CREATE INDEX IF NOT EXISTS inbox_processing ON inbox(clinic_id, wa_id) WHERE state = 'processing';
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  clinic_id TEXT NOT NULL,
  wa_id TEXT NOT NULL,
  handover_id INTEGER,
  staff TEXT,
  body TEXT,
  state TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  due_at INTEGER NOT NULL,
  provider_id TEXT,
  UNIQUE(handover_id, staff)
);
CREATE INDEX IF NOT EXISTS notifications_due ON notifications(state, due_at);
CREATE INDEX IF NOT EXISTS notifications_receipt ON notifications(clinic_id, provider_id);
-- Legacy duplicate markers from before the durable inbox.
CREATE TABLE IF NOT EXISTS seen_messages (
  wa_message_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS staff_users (
  id INTEGER PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  phone TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'staff',
  password_hash TEXT,
  setup_token_hash TEXT,
  setup_expires_at INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE (clinic_id, phone)
);
CREATE TABLE IF NOT EXISTS staff_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  clinic_id TEXT NOT NULL,
  csrf TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  user_id INTEGER,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_clinic ON activity (clinic_id, id);
CREATE TABLE IF NOT EXISTS password_resets (
  user_id INTEGER PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS review_requests (
  appointment_id INTEGER PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  wa_id TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS review_requests_patient ON review_requests (clinic_id, wa_id, status, created_at);
CREATE TABLE IF NOT EXISTS follow_ups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  appointment_id INTEGER NOT NULL UNIQUE,
  clinic_id TEXT NOT NULL,
  wa_id TEXT NOT NULL,
  patient_name TEXT NOT NULL,
  rule_name TEXT NOT NULL,
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS follow_ups_due ON follow_ups (status, due_date);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  clinic_id TEXT NOT NULL,
  appointment_id INTEGER NOT NULL,
  wa_id TEXT NOT NULL,
  amount_paise INTEGER NOT NULL,
  status TEXT NOT NULL,
  hold_until INTEGER NOT NULL,
  link_id TEXT,
  short_url TEXT,
  razorpay_payment_id TEXT,
  paid_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS payments_appointment ON payments (appointment_id);
CREATE INDEX IF NOT EXISTS payments_status ON payments (status, hold_until);
CREATE UNIQUE INDEX IF NOT EXISTS payments_link ON payments (link_id);
CREATE TABLE IF NOT EXISTS usage (
  id INTEGER PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  amount REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS usage_clinic ON usage (clinic_id, at);
CREATE TABLE IF NOT EXISTS summary_recipients (
  clinic_id TEXT NOT NULL,
  date TEXT NOT NULL,
  phone TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  failures INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (clinic_id, date, phone)
);
CREATE TABLE IF NOT EXISTS summaries_sent (
  clinic_id TEXT NOT NULL,
  date TEXT NOT NULL,
  PRIMARY KEY (clinic_id, date)
);
`;

export function openDb(file: string): Db {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = FULL"); // Sync the WAL before acknowledging a webhook.
  db.pragma("busy_timeout = 5000");
  // Columns added after the first release; CREATE TABLE IF NOT EXISTS leaves old tables as they were.
  const cols = (db.prepare("PRAGMA table_info(appointments)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length && !cols.includes("doctor_id")) db.exec("ALTER TABLE appointments ADD COLUMN doctor_id TEXT NOT NULL DEFAULT ''");
  for (const column of ["schedule_version", "evening_reminder_failures", "short_reminder_failures"]) {
    if (cols.length && !cols.includes(column)) db.exec(`ALTER TABLE appointments ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
  }
  if (cols.length && !cols.includes("moved_at")) db.exec("ALTER TABLE appointments ADD COLUMN moved_at INTEGER");
  for (const kind of ["evening", "short"]) {
    if (cols.length && !cols.includes(kind + "_reminder_state")) {
      // Older flags include skipped and rejected sends. Avoid replaying them or claiming acceptance.
      db.transaction(() => {
        db.exec(`ALTER TABLE appointments ADD COLUMN ${kind}_reminder_state TEXT NOT NULL DEFAULT 'pending'`);
        db.exec(`UPDATE appointments SET ${kind}_reminder_state = 'legacy' WHERE ${kind}_reminder_sent = 1`);
      })();
    }
  }
  const pcols = (db.prepare("PRAGMA table_info(patients)").all() as { name: string }[]).map((c) => c.name);
  if (pcols.length && !pcols.includes("language")) db.exec("ALTER TABLE patients ADD COLUMN language TEXT NOT NULL DEFAULT ''");
  db.exec(SCHEMA);
  const noticeCols = db.prepare("PRAGMA table_info(notifications)").all() as { name: string }[];
  if (!noticeCols.some(c => c.name === "urgent")) db.exec("ALTER TABLE notifications ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0");
  return db;
}

// ---------- clinics ----------

export function upsertClinic(db: Db, profile: ClinicProfile): void {
  db.prepare(
    `INSERT INTO clinics (id, phone_number_id, profile, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET phone_number_id = excluded.phone_number_id,
       profile = excluded.profile, updated_at = MAX(clinics.updated_at + 1, excluded.updated_at)`,
  ).run(profile.id, profile.phoneNumberId, JSON.stringify(profile), Date.now());
}

function parseClinic(row: { profile: string } | undefined): ClinicProfile | undefined {
  return row ? ClinicProfile.parse(JSON.parse(row.profile)) : undefined;
}

export function clinicById(db: Db, id: string): ClinicProfile | undefined {
  return parseClinic(db.prepare("SELECT profile FROM clinics WHERE id = ? AND active = 1").get(id) as any);
}

export function clinicByPhoneNumberId(db: Db, phoneNumberId: string): ClinicProfile | undefined {
  return parseClinic(
    db.prepare("SELECT profile FROM clinics WHERE phone_number_id = ? AND active = 1").get(phoneNumberId) as any,
  );
}

export function allClinics(db: Db): ClinicProfile[] {
  return (db.prepare("SELECT profile FROM clinics WHERE active = 1").all() as { profile: string }[]).map(
    (r) => parseClinic(r)!,
  );
}

// ---------- patients and messages ----------

export function getOrCreatePatient(db: Db, clinicId: string, waId: string, name?: string): Patient {
  const now = Date.now();
  db.prepare(
    `INSERT INTO patients (clinic_id, wa_id, name, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (clinic_id, wa_id) DO UPDATE SET name = COALESCE(excluded.name, patients.name)`,
  ).run(clinicId, waId, name ?? null, now);
  return db.prepare("SELECT * FROM patients WHERE clinic_id = ? AND wa_id = ?").get(clinicId, waId) as Patient;
}

export function getPatient(db: Db, clinicId: string, waId: string): Patient | undefined {
  return db.prepare("SELECT * FROM patients WHERE clinic_id = ? AND wa_id = ?").get(clinicId, waId) as
    | Patient
    | undefined;
}

export function touchInbound(db: Db, clinicId: string, waId: string, at = Date.now()): void {
  db.prepare("UPDATE patients SET last_inbound_at = ? WHERE clinic_id = ? AND wa_id = ?").run(at, clinicId, waId);
}

export function setPatientLanguage(db: Db, clinicId: string, waId: string, language: string): void {
  db.prepare("UPDATE patients SET language = ? WHERE clinic_id = ? AND wa_id = ?").run(language, clinicId, waId);
}

export function setPausedUntil(db: Db, clinicId: string, waId: string, until: number): void {
  db.prepare("UPDATE patients SET paused_until = ? WHERE clinic_id = ? AND wa_id = ?").run(until, clinicId, waId);
}

export function addMessage(db: Db, clinicId: string, waId: string, sender: Sender, body: string, at = Date.now()): void {
  db.prepare("INSERT INTO messages (clinic_id, wa_id, sender, body, created_at) VALUES (?, ?, ?, ?, ?)").run(
    clinicId, waId, sender, body, at,
  );
}

export function recentMessages(db: Db, clinicId: string, waId: string, limit = 20): MessageRow[] {
  const rows = db
    .prepare("SELECT * FROM messages WHERE clinic_id = ? AND wa_id = ? ORDER BY id DESC LIMIT ?")
    .all(clinicId, waId, limit) as MessageRow[];
  return rows.reverse();
}

export function countBotRepliesSince(db: Db, clinicId: string, waId: string, since: number): number {
  return (
    db
      .prepare("SELECT COUNT(*) AS n FROM messages WHERE clinic_id = ? AND wa_id = ? AND sender = 'bot' AND created_at >= ?")
      .get(clinicId, waId, since) as { n: number }
  ).n;
}

export function countPatientMessagesLike(db: Db, clinicId: string, waId: string, prefix: string, since: number): number {
  return (
    db
      .prepare("SELECT COUNT(*) AS n FROM messages WHERE clinic_id = ? AND wa_id = ? AND sender = 'patient' AND created_at >= ? AND substr(body, 1, ?) = ?")
      .get(clinicId, waId, since, prefix.length, prefix) as { n: number }
  ).n;
}

export interface ChatSummary {
  wa_id: string;
  name: string | null;
  last_body: string;
  last_sender: Sender;
  last_at: number;
  paused_until: number;
}

export function recentChats(db: Db, clinicId: string, limit = 30): ChatSummary[] {
  return db
    .prepare(
      `SELECT m.wa_id, p.name, m.body AS last_body, m.sender AS last_sender, m.created_at AS last_at, p.paused_until
       FROM messages m JOIN patients p ON p.clinic_id = m.clinic_id AND p.wa_id = m.wa_id
       WHERE m.id IN (SELECT MAX(id) FROM messages WHERE clinic_id = ? GROUP BY wa_id)
       ORDER BY m.id DESC LIMIT ?`,
    )
    .all(clinicId, limit) as ChatSummary[];
}

// ---------- appointments ----------

/** SQL and values limiting appointments to one doctor's calendar (null: every appointment). */
function doctorFilter(doctorIds: string[] | null | undefined): [string, string[]] {
  return doctorIds ? [` AND doctor_id IN (${doctorIds.map(() => "?").join(",")})`, doctorIds] : ["", []];
}

/** Reserve both the written slot and the actual instant on inconsistent legacy records. */
export function bookedTimesOn(
  db: Db, clinic: ClinicProfile, date: string, dayStart: number, nextDay: number, doctorIds?: string[] | null,
): Map<string, number> {
  const [sql, ids] = doctorFilter(doctorIds);
  const rows = db.prepare(
    `SELECT date, time, start_at FROM appointments WHERE clinic_id = ?
     AND (date = ? OR (start_at >= ? AND start_at < ?)) AND status IN ('booked','confirmed')${sql}`,
  ).all(clinic.id, date, dayStart, nextDay, ...ids) as Pick<Appointment, "date" | "time" | "start_at">[];
  const counts = new Map<string, number>();
  const reserve = (time: string) => counts.set(time, (counts.get(time) ?? 0) + 1);
  for (const row of rows) {
    if (row.date === date) reserve(row.time);
    const actual = localParts(row.start_at, clinic.timezone);
    if (actual.date === date && (row.date !== date || row.time !== actual.time)) reserve(actual.time);
  }
  return counts;
}

/** Staff must reconcile conflicting times before the receptionist sends a reminder. */
export function calendarDiscrepancies(db: Db, clinic: ClinicProfile, now: number) {
  const rows = db.prepare(`SELECT * FROM appointments WHERE clinic_id = ?
    AND status IN ('booked','confirmed') AND start_at >= ? ORDER BY start_at`).all(clinic.id, now) as Appointment[];
  return rows.filter(a => !matchesCalendar(a, clinic));
}

export function matchesCalendar(a: Appointment, clinic: ClinicProfile): boolean {
  const actual = localParts(a.start_at, clinic.timezone);
  return actual.date === a.date && actual.time === a.time;
}

export function insertAppointment(
  db: Db,
  a: Pick<Appointment, "clinic_id" | "wa_id" | "patient_name" | "date" | "time" | "start_at" | "reason"> & { doctor_id?: string },
  createdAt = Date.now(),
): Appointment {
  const r = db
    .prepare(
      `INSERT INTO appointments (clinic_id, wa_id, patient_name, date, time, start_at, reason, doctor_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(a.clinic_id, a.wa_id, a.patient_name, a.date, a.time, a.start_at, a.reason, a.doctor_id ?? "", createdAt);
  return getAppointment(db, Number(r.lastInsertRowid))!;
}

/** Called inside the booking transaction. The visit keeps its identity, status and deposit. */
export function moveAppointment(
  db: Db, id: number, date: string, time: string, startAt: number, doctorId: string, now: number,
): Appointment {
  db.prepare(`UPDATE appointments SET date = ?, time = ?, start_at = ?, doctor_id = ?,
    moved_at = ?, evening_reminder_state = 'pending', short_reminder_state = 'pending',
    schedule_version = schedule_version + 1, evening_reminder_sent = 0, short_reminder_sent = 0,
    evening_reminder_failures = 0, short_reminder_failures = 0 WHERE id = ?`)
    .run(date, time, startAt, doctorId, now, id);
  return getAppointment(db, id)!;
}

export function getAppointment(db: Db, id: number): Appointment | undefined {
  return db.prepare("SELECT * FROM appointments WHERE id = ?").get(id) as Appointment | undefined;
}

export function upcomingForPatient(db: Db, clinicId: string, waId: string, now = Date.now()): Appointment[] {
  return db
    .prepare(
      `SELECT * FROM appointments WHERE clinic_id = ? AND wa_id = ? AND start_at >= ?
       AND status IN ('booked','confirmed') ORDER BY start_at`,
    )
    .all(clinicId, waId, now) as Appointment[];
}

export function appointmentsOn(db: Db, clinicId: string, date: string): Appointment[] {
  return db
    .prepare("SELECT * FROM appointments WHERE clinic_id = ? AND date = ? AND status != 'cancelled' ORDER BY time")
    .all(clinicId, date) as Appointment[];
}

export function setAppointmentStatus(db: Db, id: number, status: AppointmentStatus): void {
  db.prepare("UPDATE appointments SET status = ? WHERE id = ?").run(status, id);
}

export type ReminderKind = "evening" | "short";
export type SendResult = "accepted" | "retrying" | "failed" | "skipped";

/** A provider call can finish after staff or the patient moved or cancelled the visit. */
export function recordReminderResult(db: Db, appt: Appointment, which: ReminderKind, result: SendResult, attempted = true, now = Date.now()): void {
  const col = which + "_reminder";
  const failed = result === "failed" || result === "retrying";
  db.transaction(() => {
    const row = db.prepare(`UPDATE appointments SET ${col}_state = ?, ${col}_sent = ?,
        ${col}_failures = ${col}_failures + ?
      WHERE id = ? AND clinic_id = ? AND wa_id = ? AND schedule_version = ?
        AND status IN ('booked','confirmed') AND ${col}_state IN ('pending','retrying')`)
      .run(result, Number(result === "accepted"), Number(attempted && failed),
        appt.id, appt.clinic_id, appt.wa_id, appt.schedule_version);
    if (row.changes && result === "failed") {
      addHandover(db, appt.clinic_id, appt.wa_id, "unanswered",
        `Could not send the ${which === "short" ? "2-hour" : "evening"} reminder for visit #${appt.id} (${appt.date} ${appt.time}). Please contact the patient.`, now);
    }
  })();
}

export function activeAppointmentsBetween(db: Db, fromMs: number, toMs: number): Appointment[] {
  return db
    .prepare(
      "SELECT * FROM appointments WHERE start_at >= ? AND start_at < ? AND status IN ('booked','confirmed') ORDER BY start_at",
    )
    .all(fromMs, toMs) as Appointment[];
}

// ---------- review requests ----------

export type ReviewStatus = "sent" | "skipped_recent" | "failed";

/** Attended appointments in the time range that have no review request decision yet. */
export function attendedWithoutReview(db: Db, fromMs: number, toMs: number): Appointment[] {
  return db
    .prepare(
      `SELECT a.* FROM appointments a LEFT JOIN review_requests r ON r.appointment_id = a.id
       WHERE a.start_at >= ? AND a.start_at < ? AND a.status = 'attended' AND r.appointment_id IS NULL
       ORDER BY a.start_at`,
    )
    .all(fromMs, toMs) as Appointment[];
}

/** Records the decision for one appointment. Returns false if one was already recorded. */
export function recordReview(db: Db, appt: Appointment, status: ReviewStatus, at: number): boolean {
  const r = db
    .prepare("INSERT OR IGNORE INTO review_requests (appointment_id, clinic_id, wa_id, status, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(appt.id, appt.clinic_id, appt.wa_id, status, at);
  return r.changes === 1;
}

export function setReviewStatus(db: Db, appointmentId: number, status: ReviewStatus): void {
  db.prepare("UPDATE review_requests SET status = ? WHERE appointment_id = ?").run(status, appointmentId);
}

export function lastReviewSentAt(db: Db, clinicId: string, waId: string): number | undefined {
  const row = db
    .prepare("SELECT MAX(created_at) AS t FROM review_requests WHERE clinic_id = ? AND wa_id = ? AND status = 'sent'")
    .get(clinicId, waId) as { t: number | null };
  return row.t ?? undefined;
}

/** Appointment id -> review status, for the dashboard. */
export function reviewStatuses(db: Db, ids: number[]): Map<number, ReviewStatus> {
  if (ids.length === 0) return new Map();
  const rows = db
    .prepare(`SELECT appointment_id, status FROM review_requests WHERE appointment_id IN (${ids.map(() => "?").join(",")})`)
    .all(...ids) as { appointment_id: number; status: ReviewStatus }[];
  return new Map(rows.map((r) => [r.appointment_id, r.status]));
}

export function hasOpenHandover(db: Db, clinicId: string, waId: string): boolean {
  return !!db.prepare("SELECT 1 FROM handovers WHERE clinic_id = ? AND wa_id = ? AND status = 'open' LIMIT 1").get(clinicId, waId);
}

// ---------- follow-up reminders ----------

/** pending: waiting for its day; sent; accepted: patient tapped "Book a time"; declined: "Not now";
 *  skipped: not sent (already booked, or too late); cancelled: removed by staff or replaced; failed. */
export type FollowUpStatus = "pending" | "sent" | "accepted" | "declined" | "skipped" | "cancelled" | "failed";

export interface FollowUp {
  id: number;
  appointment_id: number;
  clinic_id: string;
  wa_id: string;
  patient_name: string;
  rule_name: string;
  due_date: string;
  status: FollowUpStatus;
  created_at: number;
  updated_at: number;
}

/** Plans (or re-plans) the follow-up for one visit, and cancels the patient's older pending ones. */
export function saveFollowUp(db: Db, appt: Appointment, ruleName: string, dueDate: string, now: number): FollowUp {
  return db.transaction(() => {
    db.prepare(
      "UPDATE follow_ups SET status = 'cancelled', updated_at = ? WHERE clinic_id = ? AND wa_id = ? AND status = 'pending' AND appointment_id != ?",
    ).run(now, appt.clinic_id, appt.wa_id, appt.id);
    db.prepare(
      `INSERT INTO follow_ups (appointment_id, clinic_id, wa_id, patient_name, rule_name, due_date, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)
       ON CONFLICT (appointment_id) DO UPDATE SET rule_name = excluded.rule_name, due_date = excluded.due_date,
         status = 'pending', updated_at = excluded.updated_at`,
    ).run(appt.id, appt.clinic_id, appt.wa_id, appt.patient_name, ruleName, dueDate, now, now);
    return db.prepare("SELECT * FROM follow_ups WHERE appointment_id = ?").get(appt.id) as FollowUp;
  })();
}

/** Staff removed the follow-up, or the visit is no longer marked Came. Only an unsent one changes. */
export function cancelFollowUp(db: Db, appointmentId: number, now: number): void {
  db.prepare("UPDATE follow_ups SET status = 'cancelled', updated_at = ? WHERE appointment_id = ? AND status = 'pending'")
    .run(now, appointmentId);
}

export function setFollowUpStatus(db: Db, id: number, status: FollowUpStatus, now: number): void {
  db.prepare("UPDATE follow_ups SET status = ?, updated_at = ? WHERE id = ?").run(status, now, id);
}

export function getFollowUp(db: Db, id: number): FollowUp | undefined {
  return db.prepare("SELECT * FROM follow_ups WHERE id = ?").get(id) as FollowUp | undefined;
}

/** Pending follow-ups due on or before this date (each clinic's own date is checked by the caller). */
export function pendingFollowUpsDueBy(db: Db, date: string): FollowUp[] {
  return db.prepare("SELECT * FROM follow_ups WHERE status = 'pending' AND due_date <= ? ORDER BY due_date, id").all(date) as FollowUp[];
}

/** Appointment id -> follow-up, for the dashboard. */
export function followUpsFor(db: Db, appointmentIds: number[]): Map<number, FollowUp> {
  if (appointmentIds.length === 0) return new Map();
  const rows = db
    .prepare(`SELECT * FROM follow_ups WHERE appointment_id IN (${appointmentIds.map(() => "?").join(",")})`)
    .all(...appointmentIds) as FollowUp[];
  return new Map(rows.map((f) => [f.appointment_id, f]));
}

// ---------- advance deposits ----------

/** new: link being created; awaiting: link sent, slot held; paid; expired: not paid in time (slot
 *  released); cancelled: appointment cancelled before paying; waived: staff skipped it;
 *  failed: the link could not be created (booking kept without a deposit);
 *  refund_due: paid, then the patient cancelled (staff decide on the refund). */
export type PaymentStatus = "new" | "awaiting" | "paid" | "expired" | "cancelled" | "waived" | "failed" | "refund_due";

export interface Payment {
  id: number;
  clinic_id: string;
  appointment_id: number;
  wa_id: string;
  amount_paise: number;
  status: PaymentStatus;
  hold_until: number;
  link_id: string | null;
  short_url: string | null;
  razorpay_payment_id: string | null;
  paid_at: number | null;
  created_at: number;
  updated_at: number;
}

export function insertPayment(db: Db, appt: Appointment, amountPaise: number, holdUntil: number, now: number): Payment {
  const r = db
    .prepare(
      `INSERT INTO payments (clinic_id, appointment_id, wa_id, amount_paise, status, hold_until, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'new', ?, ?, ?)`,
    )
    .run(appt.clinic_id, appt.id, appt.wa_id, amountPaise, holdUntil, now, now);
  return getPayment(db, Number(r.lastInsertRowid))!;
}

export function getPayment(db: Db, id: number): Payment | undefined {
  return db.prepare("SELECT * FROM payments WHERE id = ?").get(id) as Payment | undefined;
}

export function paymentByLink(db: Db, clinicId: string, linkId: string): Payment | undefined {
  return db.prepare("SELECT * FROM payments WHERE clinic_id = ? AND link_id = ?").get(clinicId, linkId) as Payment | undefined;
}

// Which deposit row describes an appointment: a live one (new, awaiting, paid, ...) beats an ended
// one (cancelled, expired), and a newer row beats an older one.
const ENDED = "('cancelled','expired')";

/** The current deposit for an appointment. */
export function paymentForAppointment(db: Db, appointmentId: number): Payment | undefined {
  return db
    .prepare(`SELECT * FROM payments WHERE appointment_id = ? ORDER BY (status IN ${ENDED}), id DESC LIMIT 1`)
    .get(appointmentId) as Payment | undefined;
}

export function paymentsForAppointments(db: Db, ids: number[]): Map<number, Payment> {
  const out = new Map<number, Payment>();
  if (ids.length === 0) return out;
  const rows = db
    .prepare(`SELECT * FROM payments WHERE appointment_id IN (${ids.map(() => "?").join(",")}) ORDER BY (status IN ${ENDED}) DESC, id`)
    .all(...ids) as Payment[];
  for (const p of rows) out.set(p.appointment_id, p); // the last one set wins: live and newest
  return out;
}

export function updatePayment(
  db: Db, id: number, now: number,
  fields: Partial<Pick<Payment, "status" | "link_id" | "short_url" | "razorpay_payment_id" | "paid_at" | "appointment_id">>,
): void {
  const keys = Object.keys(fields) as (keyof typeof fields)[];
  if (keys.length === 0) return;
  db.prepare(`UPDATE payments SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
    .run(...keys.map((k) => fields[k] ?? null), now, id);
}

/** Holds whose time is up (link sent or still being created, not paid). */
export function expiredHolds(db: Db, before: number): Payment[] {
  return db.prepare("SELECT * FROM payments WHERE status IN ('new','awaiting') AND hold_until < ? ORDER BY id").all(before) as Payment[];
}

/** A deposit this patient paid for an appointment they later cancelled, not yet refunded or reused. */
export function reusableDeposit(db: Db, clinicId: string, waId: string, since: number): Payment | undefined {
  return db
    .prepare(
      `SELECT p.* FROM payments p JOIN appointments a ON a.id = p.appointment_id
       WHERE p.clinic_id = ? AND p.wa_id = ? AND p.status IN ('paid','refund_due') AND a.status = 'cancelled' AND p.paid_at >= ?
       ORDER BY p.paid_at DESC LIMIT 1`,
    )
    .get(clinicId, waId, since) as Payment | undefined;
}

// ---------- hand-overs ----------

export function addHandover(db: Db, clinicId: string, waId: string, kind: string, reason: string, now = Date.now()): Handover {
  const r = db
    .prepare("INSERT INTO handovers (clinic_id, wa_id, kind, reason, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(clinicId, waId, kind, reason, now);
  return db.prepare("SELECT * FROM handovers WHERE id = ?").get(Number(r.lastInsertRowid)) as Handover;
}

export function openHandovers(db: Db, clinicId: string): Handover[] {
  return db
    .prepare("SELECT * FROM handovers WHERE clinic_id = ? AND status = 'open' ORDER BY (kind = 'urgent') DESC, id DESC")
    .all(clinicId) as Handover[];
}

export function resolveHandovers(db: Db, clinicId: string, waId: string): void {
  db.transaction(() => {
    db.prepare("UPDATE handovers SET status = 'resolved' WHERE clinic_id = ? AND wa_id = ? AND status = 'open'")
      .run(clinicId, waId);
    db.prepare("UPDATE notifications SET state = 'cancelled' WHERE clinic_id = ? AND wa_id = ? AND staff IS NOT NULL AND state = 'pending'")
      .run(clinicId, waId);
  })();
}

// ---------- daily summary ----------

export interface DayStats {
  enquiries: number;
  bookingsMade: number;
  appointmentsToday: number;
  noShows: number;
  unanswered: number;
}

export function dayStats(db: Db, clinicId: string, date: string, dayStart: number, dayEnd: number): DayStats {
  const one = (sql: string, ...args: unknown[]) => (db.prepare(sql).get(...args) as { n: number }).n;
  return {
    enquiries: one(
      "SELECT COUNT(DISTINCT wa_id) AS n FROM messages WHERE clinic_id = ? AND sender = 'patient' AND created_at >= ? AND created_at < ?",
      clinicId, dayStart, dayEnd,
    ),
    bookingsMade: one(
      "SELECT COUNT(*) AS n FROM appointments WHERE clinic_id = ? AND created_at >= ? AND created_at < ?",
      clinicId, dayStart, dayEnd,
    ),
    appointmentsToday: one(
      "SELECT COUNT(*) AS n FROM appointments WHERE clinic_id = ? AND date = ? AND status != 'cancelled'",
      clinicId, date,
    ),
    noShows: one(
      "SELECT COUNT(*) AS n FROM appointments WHERE clinic_id = ? AND date = ? AND status = 'no_show'",
      clinicId, date,
    ),
    unanswered: one(
      "SELECT COUNT(*) AS n FROM handovers WHERE clinic_id = ? AND created_at >= ? AND created_at < ?",
      clinicId, dayStart, dayEnd,
    ),
  };
}

/** The old scheduler claimed entire days. Respect those claims when upgrading mid-evening. */
export function dueSummaryRecipients(db: Db, clinic: ClinicProfile, date: string) {
  if (db.prepare("SELECT 1 FROM summaries_sent WHERE clinic_id = ? AND date = ?").get(clinic.id, date)) return [];
  const add = db.prepare("INSERT OR IGNORE INTO summary_recipients (clinic_id, date, phone) VALUES (?, ?, ?)");
  for (const phone of clinic.staffPhones) add.run(clinic.id, date, phone);
  const due = db.prepare(`SELECT phone, failures FROM summary_recipients
    WHERE clinic_id = ? AND date = ? AND state IN ('pending','retrying') ORDER BY rowid`).all(clinic.id, date) as
    { phone: string; failures: number }[];
  return due.filter(r => clinic.staffPhones.includes(r.phone));
}

export function recordSummaryResult(db: Db, clinicId: string, date: string, phone: string, result: SendResult) {
  db.prepare(`UPDATE summary_recipients SET state = ?, failures = failures + ?
    WHERE clinic_id = ? AND date = ? AND phone = ? AND state IN ('pending','retrying')`)
    .run(result, Number(result !== "accepted"), clinicId, date, phone);
}

export function summaryProblems(db: Db, clinicId: string, since: string) {
  return db.prepare(`SELECT date, phone, state FROM summary_recipients WHERE clinic_id = ?
    AND date >= ? AND state != 'accepted' ORDER BY date DESC`).all(clinicId, since) as
    { date: string; phone: string; state: SendState }[];
}

/** Counts of rows removed by deletePatientData, by table. */
export type DeletedCounts = Record<"pilot_reminders" | "inbox" | "notifications" | "patients" | "messages" | "appointments" | "handovers" | "review_requests" | "follow_ups" | "payments" | "activity", number>;

/**
 * Remove everything stored about one patient at one clinic: the patient record, the chat,
 * appointments and what hangs off them (reminders, follow-ups, review requests, deposits),
 * open staff alerts, and activity-log lines that mention the number. Other clinics' data
 * for the same number is left alone. Runs in one transaction.
 */
export function deletePatientData(db: Db, clinicId: string, waId: string): DeletedCounts {
  const run = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args).changes;
  return db.transaction(() => ({
    pilot_reminders: run("DELETE FROM pilot_reminders WHERE clinic_id = ? AND appointment_id IN (SELECT id FROM appointments WHERE clinic_id = ? AND wa_id = ?)", clinicId, clinicId, waId),
    inbox: run("UPDATE inbox SET state = 'done', payload = NULL, wa_id = NULL WHERE clinic_id = ? AND wa_id = ?", clinicId, waId),
    notifications: run("DELETE FROM notifications WHERE clinic_id = ? AND wa_id = ?", clinicId, waId),
    review_requests: run("DELETE FROM review_requests WHERE clinic_id = ? AND wa_id = ?", clinicId, waId),
    follow_ups: run("DELETE FROM follow_ups WHERE clinic_id = ? AND wa_id = ?", clinicId, waId),
    payments: run("DELETE FROM payments WHERE clinic_id = ? AND wa_id = ?", clinicId, waId),
    appointments: run("DELETE FROM appointments WHERE clinic_id = ? AND wa_id = ?", clinicId, waId),
    handovers: run("DELETE FROM handovers WHERE clinic_id = ? AND wa_id = ?", clinicId, waId),
    messages: run("DELETE FROM messages WHERE clinic_id = ? AND wa_id = ?", clinicId, waId),
    activity: run("DELETE FROM activity WHERE clinic_id = ? AND instr(COALESCE(detail, ''), ?) > 0", clinicId, waId),
    patients: run("DELETE FROM patients WHERE clinic_id = ? AND wa_id = ?", clinicId, waId),
  }))();
}
