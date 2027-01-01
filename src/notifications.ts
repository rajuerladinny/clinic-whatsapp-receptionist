import { pilotMode } from "./pilot.js";
import { clinicUsesLogins } from "./auth.js";
import type { ClinicProfile } from "./clinic.js";
import { config } from "./config.js";
import { type Db, type Handover, addHandover, addMessage, clinicById, getPatient } from "./db.js";
import type { AppCtx } from "./handler.js";
import { WhatsAppSendError } from "./whatsapp.js";

type Notice = {
  id: number; clinic_id: string; wa_id: string; handover_id: number | null; staff: string | null;
  body: string | null; urgent: number; attempts: number; due_at: number;
};

// Construct links at send time. Never persist a dashboard key in retry data.
export function dashboardLink(db: Db, clinic: ClinicProfile, waId?: string): string {
  const base = `${config.publicBaseUrl}/dashboard/${clinic.id}${waId ? `/chat/${waId}` : ""}`;
  return clinicUsesLogins(db, clinic.id) ? base : `${base}?k=${clinic.dashboardKey}`;
}

export function queueText(db: Db, clinicId: string, waId: string, body: string, now: number, urgent = false) {
  return Number(db.prepare("INSERT INTO notifications (clinic_id, wa_id, body, due_at, urgent) VALUES (?, ?, ?, ?, ?)")
    .run(clinicId, waId, body, now, Number(urgent)).lastInsertRowid);
}

export function queueHandover(db: Db, clinic: ClinicProfile, waId: string, kind: string, reason: string, now: number) {
  return db.transaction(() => {
    const h = addHandover(db, clinic.id, waId, kind, reason, now);
    const insert = db.prepare("INSERT INTO notifications (clinic_id, wa_id, handover_id, staff, due_at) VALUES (?, ?, ?, ?, ?)");
    return [...new Set(clinic.staffPhones)].map(phone =>
      Number(insert.run(clinic.id, waId, h.id, phone, now).lastInsertRowid));
  })();
}

// A patient reply can be stale or already delivered. Ask a person to check instead of replaying it.
function needsReview(db: Db, row: Notice, reason: string, now: number) {
  db.transaction(() => {
    if (!db.prepare("UPDATE notifications SET state = 'failed', body = NULL WHERE id = ? AND state = 'sending'").run(row.id).changes) return;
    if (!row.staff) {
      addMessage(db, row.clinic_id, row.wa_id, "system", reason, now);
      addHandover(db, row.clinic_id, row.wa_id, "unanswered", reason, now);
    }
  })();
}

// Called once under the active host lock, before accepting traffic.
export function recoverSends(db: Db, now: number) {
  db.prepare("UPDATE pilot_reminders SET sending = 0 WHERE sending = 1").run();
  for (const row of db.prepare("SELECT * FROM notifications WHERE state = 'sending'").all() as Notice[]) {
    needsReview(db, row, "Reply interrupted. Check WhatsApp before contacting the patient.", now);
  }
}

async function deliver(ctx: AppCtx, id: number, now: number) {
  const { db } = ctx;
  const row = db.prepare(`UPDATE notifications SET state = 'sending', attempts = attempts + 1
    WHERE id = ? AND state = 'pending' AND due_at <= ? RETURNING *`).get(id, now) as Notice | undefined;
  if (!row) return;
  const clinic = clinicById(db, row.clinic_id);
  if (!clinic) return needsReview(db, row, "Clinic configuration missing. Check chat.", now);
  const { wa_id: waId, staff } = row;
  let providerId: string | void = undefined;
  try {
    if (staff) {
      const h = db.prepare("SELECT * FROM handovers WHERE id = ? AND clinic_id = ? AND wa_id = ? AND status = 'open'")
        .get(row.handover_id, clinic.id, waId) as Handover | undefined;
      if (!h || !clinic.staffPhones.includes(staff)) {
        db.prepare("UPDATE notifications SET state = ? WHERE id = ?").run(h ? "failed" : "cancelled", id);
        return;
      }
      const name = getPatient(db, clinic.id, waId)?.name;
      const who = name ? `${name} (+${waId})` : `+${waId}`;
      const label = h.kind === "urgent" ? `URGENT: ${h.reason}` : h.reason;
      providerId = await ctx.sender.sendTemplate(clinic, staff, clinic.templates.staffAlert, [who, label, dashboardLink(db, clinic, waId)]);
    } else {
      if (!row.urgent && pilotMode(db, clinic, now).manual) {
        return needsReview(db, row, "Pilot paused. Check the unsent reply and contact the patient.", now);
      }
      if (now - row.due_at > 5 * 60_000) return needsReview(db, row, "Queued reply expired. Check chat and contact the patient.", now);
      await ctx.sender.sendText(clinic, waId, row.body!);
    }
  } catch (err) {
    // Retry explicit temporary rejections only. A timeout may mean WhatsApp accepted the send.
    if (staff && row.attempts < 3 && err instanceof WhatsAppSendError && (err.status >= 500 || [408, 425, 429].includes(err.status))) {
      db.prepare(`UPDATE notifications SET state = CASE WHEN EXISTS (
        SELECT 1 FROM handovers WHERE id = handover_id AND status = 'open') THEN 'pending' ELSE 'cancelled' END,
        due_at = ? WHERE id = ?`).run(now + 60_000, id);
    } else {
      needsReview(db, row, "WhatsApp reply failed or delivery is uncertain. Check WhatsApp and call the patient.", now);
    }
    ctx.log?.(staff ? "Staff alert failed" : "Patient reply failed");
    return;
  }
  if (staff) {
    // The signed failure webhook can arrive before the HTTP send response.
    const failed = providerId && db.prepare("SELECT 1 FROM inbox WHERE clinic_id = ? AND event_id = ?")
      .get(clinic.id, "failed:" + providerId);
    db.prepare("UPDATE notifications SET state = ?, provider_id = ? WHERE id = ?")
      .run(failed ? "failed" : "accepted", providerId || null, id);
  } else {
    db.transaction(() => {
      if (db.prepare("DELETE FROM notifications WHERE id = ?").run(id).changes) addMessage(db, clinic.id, waId, "bot", row.body!, now);
    })();
  }
}

export async function sendQueued(ctx: AppCtx, ids: number[], now = ctx.now?.() ?? Date.now()) {
  await Promise.all(ids.map(id => deliver(ctx, id, now)));
}

export async function resumeNotifications(ctx: AppCtx, now: number) {
  const rows = ctx.db.prepare("SELECT id FROM notifications WHERE state = 'pending' AND due_at <= ? ORDER BY id LIMIT 100")
    .all(now) as { id: number }[];
  await sendQueued(ctx, rows.map(row => row.id), now);
}

export function staffDeliveryFailed(db: Db, clinicId: string, staff: string, providerId: string) {
  return db.prepare("UPDATE notifications SET state = 'failed' WHERE clinic_id = ? AND staff = ? AND provider_id = ?")
    .run(clinicId, staff, providerId).changes > 0;
}

export function alertProblems(db: Db, clinicId: string) {
  return db.prepare(`SELECT n.handover_id, n.staff, n.state, n.attempts FROM notifications n
    JOIN handovers h ON n.handover_id = h.id WHERE n.clinic_id = ? AND h.status = 'open'
    AND (n.state = 'failed' OR (n.state = 'pending' AND n.attempts > 0))`)
    .all(clinicId) as { handover_id: number; staff: string; state: string; attempts: number }[];
}

export async function reply(ctx: AppCtx, clinic: ClinicProfile, waId: string, text: string) {
  const now = ctx.now?.() ?? Date.now();
  await sendQueued(ctx, [queueText(ctx.db, clinic.id, waId, text, now)], now);
}

export async function raiseHandover(
  ctx: AppCtx, clinic: ClinicProfile, waId: string, _name: string | null, kind: string, reason: string,
) {
  const now = ctx.now?.() ?? Date.now();
  await sendQueued(ctx, queueHandover(ctx.db, clinic, waId, kind, reason, now), now);
}
