import { type StaffUser, logActivity } from "./auth.js";
import type { ClinicProfile } from "./clinic.js";
import { config } from "./config.js";
import { costSummary } from "./costs.js";
import { type Db, addHandover } from "./db.js";
import { rehearsalStatus } from "./rehearsal.js";
import { addDays, localParts, localToUtc } from "./time.js";

export const INCIDENTS = {
  wrong_patient: "Wrong-patient action",
  duplicate: "Duplicate slot",
  missed_urgent: "Missed urgent escalation",
  data_loss: "Unexplained data loss",
};

export interface Pilot {
  clinic_id: string; run_id: number; started_at: number; ends_at: number; timezone: string;
  state: "active" | "paused" | "signed"; revision: number;
  baseline_bookings: number | null; baseline_no_shows: number | null;
  signed_at: number | null; signed_by: number | null;
}
export interface Incident {
  id: number; kind: keyof typeof INCIDENTS; opened_at: number; closed_at: number | null;
}
export function pilotFor(db: Db, id: string) {
  return db.prepare("SELECT * FROM pilots WHERE clinic_id = ?").get(id) as Pilot | undefined;
}

export function incidents(db: Db, id: string) {
  return db.prepare("SELECT * FROM pilot_incidents WHERE clinic_id = ? ORDER BY id DESC").all(id) as Incident[];
}

export function pilotDays(p: Pilot) {
  const first = localParts(p.started_at, p.timezone).date;
  return Array.from({ length: 14 }, (_, i) => addDays(first, i));
}

// No enrollment means existing clinic behavior. Never automatically expand at expiry.
export function pilotMode(db: Db, clinic: ClinicProfile, now: number) {
  const pilot = pilotFor(db, clinic.id);
  if (!pilot) return { pilot, manual: false };
  const latest = rehearsalStatus(db, clinic, config);
  const manual = pilot.state !== "active" || now >= pilot.ends_at || now < pilot.started_at ||
    !latest?.complete || latest.run.id !== pilot.run_id || config.demoMode || config.standby;
  return { pilot, manual };
}

export function pilotProfile(clinic: ClinicProfile): ClinicProfile {
  return {
    ...clinic, voiceNotes: false,
    payments: { ...clinic.payments, depositRupees: undefined },
    reviews: { ...clinic.reviews, link: undefined },
    followUps: { ...clinic.followUps, rules: [], defaultRule: undefined },
  };
}

export function failedChange(db: Db, id: string, now: number) {
  db.prepare(`INSERT INTO pilot_change_failures SELECT clinic_id, ? FROM pilots
    WHERE clinic_id = ? AND started_at <= ? AND ends_at > ?`).run(now, id, now, now);
}

const count = (value: unknown) => value == null || value === "" ? null :
  typeof value === "string" && /^\d{1,7}$/.test(value) ? Number(value) : NaN;

export function pilotAction(db: Db, clinic: ClinicProfile, user: StaffUser, fields: Record<string, unknown>, now: number) {
  const id = clinic.id;
  if (user.clinic_id !== id || !user.active) return 403;
  const owner = user.role === "owner";
  const { action, revision, day, kind } = fields;
  return db.transaction(() => {
    const p = pilotFor(db, id);
    const ready = () => {
      const status = rehearsalStatus(db, clinic, config);
      return status?.complete && String(status.run.id) === fields.run && !config.demoMode && !config.standby
        ? status.run.id : undefined;
    };
    const log = (text: string) => logActivity(db, id, user.id, text, "", now);
    if (action === "start") {
      if (!owner) return 403;
      const run = ready();
      if (p || !run || fields.approved !== "yes" ||
          db.prepare("SELECT 1 FROM pilots WHERE state != 'signed'").get() ||
          db.prepare("SELECT 1 FROM payments WHERE clinic_id = ? AND status IN ('new','awaiting')").get(id)) return 409;
      const bookings = count(fields.bookings);
      const missed = count(fields.missed);
      if (Number.isNaN(bookings) || Number.isNaN(missed)) return 400;
      const first = localParts(now, clinic.timezone).date;
      const end = localToUtc(addDays(first, 14), "00:00", clinic.timezone);
      db.prepare(`INSERT INTO pilots (clinic_id, run_id, started_at, ends_at, timezone, state,
        baseline_bookings, baseline_no_shows, started_by) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)`)
        .run(id, run, now, end, clinic.timezone, bookings, missed, user.id);
      log("Approved and started supervised pilot");
      return 303;
    }
    if (!p || p.state === "signed") return 409;
    // Anyone on duty can stop automation, including from a stale page.
    if (action === "pause" || action === "incident") {
      if (action === "incident") {
        if (typeof kind !== "string" || !Object.hasOwn(INCIDENTS, kind)) return 400;
        db.prepare("INSERT INTO pilot_incidents (clinic_id, kind, opened_by, opened_at) VALUES (?, ?, ?, ?)").run(id, kind, user.id, now);
        log("Reported pilot incident · " + INCIDENTS[kind as keyof typeof INCIDENTS]);
      } else log("Paused supervised pilot");
      db.prepare("UPDATE pilots SET state = 'paused', revision = revision + 1 WHERE clinic_id = ?").run(id);
      // A quick resume must not flush previously queued patient replies.
      const held = db.prepare(`UPDATE notifications SET state = 'cancelled', body = NULL
        WHERE clinic_id = ? AND state = 'pending' AND staff IS NULL AND urgent = 0 RETURNING wa_id`).all(id) as { wa_id: string }[];
      for (const phone of new Set(held.map(row => row.wa_id))) {
        addHandover(db, id, phone, "unanswered", "Pilot paused with an unsent reply. Check the chat and contact the patient.", now);
      }
      return 303;
    }
    if (revision !== String(p.revision)) return 409;
    if (action === "review") {
      if (typeof day !== "string" || !pilotDays(p).includes(day) || day > localParts(now, p.timezone).date) return 400;
      db.prepare(`INSERT INTO pilot_reviews VALUES (?, ?, ?, ?) ON CONFLICT(clinic_id, day)
        DO UPDATE SET staff_id = excluded.staff_id, reviewed_at = excluded.reviewed_at`).run(id, day, user.id, now);
      log("Reviewed pilot day " + day);
      return 303;
    }
    if (!owner) return 403;
    if (action === "close") {
      const changed = db.prepare(`UPDATE pilot_incidents SET closed_by = ?, closed_at = ?
        WHERE clinic_id = ? AND id = ? AND closed_at IS NULL`).run(user.id, now, id, Number(fields.issue)).changes;
      if (!changed) return 409;
      log("Closed pilot issue #" + Number(fields.issue));
    } else {
      if (incidents(db, id).some(i => i.closed_at === null)) return 409;
      if (action === "resume") {
        const run = ready();
        if (!run || now >= p.ends_at || pilotMode(db, clinic, now).manual === false) return 409;
        db.prepare("UPDATE pilots SET state = 'active', run_id = ? WHERE clinic_id = ?").run(run, id);
        log("Resumed supervised pilot");
      } else if (action === "sign") {
        const reviews = db.prepare("SELECT COUNT(*) AS n FROM pilot_reviews WHERE clinic_id = ?").get(id) as { n: number };
        if (now < p.ends_at || reviews.n !== 14 || fields.approved !== "yes" || !ready() ||
          db.prepare("SELECT 1 FROM handovers WHERE clinic_id = ? AND kind = 'urgent' AND status = 'open'").get(id)) return 409;
        db.prepare("UPDATE pilots SET state = 'signed', signed_by = ?, signed_at = ? WHERE clinic_id = ?").run(user.id, now, id);
        log("Signed off supervised pilot");
      } else return 400;
    }
    db.prepare("UPDATE pilots SET revision = revision + 1 WHERE clinic_id = ?").run(id);
    return 303;
  }).immediate();
}

export function pilotScore(db: Db, p: Pilot, now: number, day?: string) {
  const id = p.clinic_id;
  const start = day ? Math.max(p.started_at, localToUtc(day, "00:00", p.timezone)) : p.started_at;
  const end = Math.min(now + 1, p.ends_at, day ? localToUtc(addDays(day, 1), "00:00", p.timezone) : Infinity);
  const range = [id, start, end] as const;
  const one = (sql: string) => (db.prepare(sql).get(...range) as { n: number }).n;
  const visits = one("SELECT COUNT(*) n FROM appointments WHERE clinic_id = ? AND created_at >= ? AND created_at < ? AND status != 'cancelled'");
  const noShows = one("SELECT COUNT(*) n FROM appointments WHERE clinic_id = ? AND start_at >= ? AND start_at < ? AND status = 'no_show'");
  const changes = one("SELECT COUNT(*) n FROM pilot_change_failures WHERE clinic_id = ? AND at >= ? AND at < ?");
  const duplicates = one("SELECT COUNT(*) n FROM pilot_incidents WHERE clinic_id = ? AND opened_at >= ? AND opened_at < ? AND kind = 'duplicate'");
  const reminders = db.prepare(`SELECT COUNT(*) due, TOTAL(accepted) accepted, TOTAL(delivered) delivered
    FROM pilot_reminders WHERE clinic_id = ? AND due_at >= ? AND due_at < ?`).get(...range) as
      { due: number; accepted: number; delivered: number };
  const alerts = db.prepare(`SELECT COUNT(*) alerts, TOTAL(status = 'open') unresolved,
    AVG((SELECT MIN(m.created_at) FROM messages m WHERE m.clinic_id = h.clinic_id AND m.wa_id = h.wa_id
      AND m.sender = 'staff' AND m.created_at >= h.created_at AND m.created_at <= ?) - h.created_at) / 60000.0 response
    FROM handovers h WHERE clinic_id = ? AND created_at >= ? AND created_at < ?`).get(now, ...range) as
      { alerts: number; unresolved: number; response: number | null };
  const share = Math.max(0, end - start) / (30 * 86400000);
  const cost = costSummary(db, id, start, end, share);
  return { visits, noShows, changes, duplicates, ...reminders, ...alerts, perBooking: visits ? cost.total / visits : null };
}
