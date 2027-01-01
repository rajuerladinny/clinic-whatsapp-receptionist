import { pilotMode } from "./pilot.js";
import type { ClinicProfile } from "./clinic.js";
import { type Db, addMessage, clinicById, clinicByPhoneNumberId, getOrCreatePatient } from "./db.js";
import type { AppCtx } from "./handler.js";
import { queueHandover } from "./notifications.js";
import { urgentCue } from "./urgent.js";
import type { InboundEvent } from "./whatsapp.js";

interface Work {
  id: number; clinic_id: string; wa_id: string; payload: string; received_at: number;
}

/** Commit the whole delivery before acknowledging Meta. Keep old duplicate markers readable. */
export function acceptEvents(ctx: AppCtx, events: InboundEvent[], receipts: { phoneNumberId: string; id: string }[] = []) {
  const { db } = ctx;
  db.transaction(() => {
    for (const receipt of receipts) {
      const clinic = clinicByPhoneNumberId(db, receipt.phoneNumberId);
      if (!clinic) continue;
      const updated = db.prepare("UPDATE pilot_reminders SET delivered = 1 WHERE clinic_id = ? AND provider_id = ?")
        .run(clinic.id, receipt.id);
      // A receipt can race the provider response. Keep an ID only during an outstanding send.
      if (!updated.changes && db.prepare("SELECT 1 FROM pilot_reminders WHERE clinic_id = ? AND sending = 1").get(clinic.id)) {
        db.prepare("INSERT OR IGNORE INTO inbox (clinic_id, event_id, state, received_at) VALUES (?, ?, 'done', ?)")
          .run(clinic.id, "delivered:" + receipt.id, ctx.now?.() ?? Date.now());
      }
    }
    const insert = db.prepare(`INSERT INTO inbox (clinic_id, event_id, wa_id, payload, received_at, priority)
      SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM seen_messages WHERE wa_message_id = ?)
      ON CONFLICT(clinic_id, event_id) DO NOTHING`);
    for (const ev of events) {
      const clinic = clinicByPhoneNumberId(db, ev.phoneNumberId);
      if (!clinic) {
        ctx.log?.("Ignoring webhook for an unconfigured phone number");
        continue;
      }
      const waId = ev.kind === "message" ? ev.from : ev.to;
      const urgent = ev.kind === "message" && ev.type === "text" && urgentCue(ev.text ?? "");
      const now = ctx.now?.() ?? Date.now();
      // A restart or a delayed worker must not turn a staff-only request into a bot action.
      const payload = ev.kind === "message" && pilotMode(db, clinic, now).manual ? { ...ev, staffOnly: true } : ev;
      insert.run(clinic.id, ev.id, waId, JSON.stringify(payload), now, Number(urgent), ev.id);
    }
  })();
}

function finish(db: Db, id: number) {
  db.prepare("UPDATE inbox SET state = 'done', payload = NULL, wa_id = NULL WHERE id = ?").run(id);
}

// A booking tool may have committed before the process died. Leave the original request
// with a human instead of running the tool chain a second time.
function review(db: Db, work: Work, now: number) {
  db.transaction(() => {
    const clinic = clinicById(db, work.clinic_id);
    if (!clinic) return;
    const ev = JSON.parse(work.payload) as InboundEvent;
    const waId = work.wa_id;
    getOrCreatePatient(db, clinic.id, waId);
    const original = ev.kind === "message" ? ev.text || ev.type : ev.kind === "echo" ? ev.text : ev.title;
    addMessage(db, clinic.id, waId, "system", `Interrupted request: ${original.slice(0, 2000)}`, now);
    queueHandover(db, clinic, waId, "unanswered", "Processing interrupted. Check chat, appointments and payments before acting.", now);
    finish(db, work.id);
  })();
}

export function recoverInbox(db: Db, now: number) {
  // Urgent text, receipts and echoes commit their effects and finish marker atomically.
  db.prepare(`UPDATE inbox SET state = 'pending' WHERE state = 'processing'
    AND (priority = 1 OR json_extract(payload, '$.kind') != 'message')`).run();
  for (const work of db.prepare("SELECT * FROM inbox WHERE state = 'processing'").all() as Work[]) review(db, work, now);
}

type Process = (ctx: AppCtx, clinic: ClinicProfile, ev: InboundEvent, complete: () => void, received: number) => Promise<void>;

/** Claim one item per chat at a time. Other chats continue even when a model call is slow. */
export async function drainInbox(ctx: AppCtx, process: Process) {
  const { db } = ctx;
  const chats = db.prepare("SELECT DISTINCT clinic_id, wa_id FROM inbox WHERE state = 'pending'")
    .all() as Pick<Work, "clinic_id" | "wa_id">[];
  // Urgent texts bypass a slow model call, including one in the same chat.
  const claim = db.prepare(`UPDATE inbox SET state = 'processing' WHERE id = (
    SELECT id FROM inbox WHERE state = 'pending' AND clinic_id = ? AND wa_id = ? ORDER BY priority DESC, id LIMIT 1)
    AND (priority = 1 OR NOT EXISTS (SELECT 1 FROM inbox WHERE state = 'processing' AND clinic_id = ? AND wa_id = ?)) RETURNING *`);
  await Promise.all(chats.map(async ({ clinic_id, wa_id }) => {
    const clinic = clinicById(db, clinic_id);
    if (!clinic) return;
    for (;;) {
      const work = claim.get(clinic_id, wa_id, clinic_id, wa_id) as Work | undefined;
      if (!work) return;
      const complete = () => finish(db, work.id);
      try {
        await process(ctx, clinic, JSON.parse(work.payload), complete, work.received_at);
        complete();
      } catch (err) {
        ctx.log?.("Inbox handling failed", err);
        if (db.prepare("SELECT 1 FROM inbox WHERE id = ? AND state = 'processing'").get(work.id)) {
          review(db, work, ctx.now?.() ?? Date.now());
        }
      }
    }
  }));
}
