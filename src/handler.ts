import { failedChange, pilotMode, pilotProfile } from "./pilot.js";
import { acceptEvents, drainInbox } from "./inbox.js";
import { emergencyNotice, urgentCue } from "./urgent.js";
import { queueHandover, queueText, reply, sendQueued, staffDeliveryFailed } from "./notifications.js";
import { type MessagesClient, runReceptionist } from "./ai.js";
import { type Lang, fromLocale, languageFor, messages, scriptLanguage } from "./i18n.js";
import type { ClinicProfile } from "./clinic.js";
import { config } from "./config.js";
import {
  type Db, addHandover, addMessage, countBotRepliesSince, countPatientMessagesLike, getAppointment,
  getFollowUp, getOrCreatePatient, getPatient, hasOpenHandover, matchesCalendar, recentMessages, setAppointmentStatus, setFollowUpStatus,
  setPatientLanguage, setPausedUntil, touchInbound,
} from "./db.js";
import { friendly } from "./time.js";
import { afterCancel, sendDepositLinks } from "./deposits.js";
import type { PaymentGateway } from "./razorpay.js";
import { audioSeconds, recordUsage } from "./costs.js";
import { type Transcriber, VOICE_PREFIX } from "./voice.js";
import type { InboundEvent, WhatsAppSender } from "./whatsapp.js";

export { dashboardLink, raiseHandover } from "./notifications.js";

export interface AppCtx {
  db: Db;
  sender: WhatsAppSender;
  ai: MessagesClient;
  /** Speech-to-text for voice notes; absent means voice notes are not understood. */
  transcriber?: Transcriber;
  /** Makes payment links for advance deposits; absent means no deposits. */
  payments?: PaymentGateway;
  now?: () => number;
  log?: (msg: string, err?: unknown) => void;
}

const HOUR = 60 * 60 * 1000;
const PAUSE_KINDS = new Set(["patient_request", "urgent", "complaint"]);
const MEDIA_LABEL: Record<string, string> = {
  audio: "voice note", image: "photo", video: "video", document: "document", location: "location", contacts: "contact",
};

export async function handleEvent(ctx: AppCtx, ev: InboundEvent) {
  acceptEvents(ctx, [ev]);
  await processInbox(ctx);
}

export function processInbox(ctx: AppCtx) {
  return drainInbox(ctx, async (ctx, clinic, ev, complete, received) => {
    if (ev.kind === "message") return handleMessage(ctx, clinic, ev, complete, received);
    ctx.db.transaction(() => {
      if (ev.kind === "failed") handleFailed(ctx, clinic, ev);
      else handleEcho(ctx, clinic, ev);
      complete();
    })();
  });
}

function handleFailed(ctx: AppCtx, clinic: ClinicProfile, ev: Extract<InboundEvent, { kind: "failed" }>) {
  ctx.log?.(`WhatsApp delivery failed for ${clinic.id} to +${ev.to}: (${ev.code}) ${ev.title}`);
  if (staffDeliveryFailed(ctx.db, clinic.id, ev.to, ev.id.slice("failed:".length))) return;
  if (!ev.to || clinic.staffPhones.includes(ev.to) || !getPatient(ctx.db, clinic.id, ev.to)) return;
  const reason = `WhatsApp could not deliver a message (${ev.code}: ${ev.title}). Please call the patient.`;
  addMessage(ctx.db, clinic.id, ev.to, "system", reason, ctx.now?.() ?? Date.now());
  addHandover(ctx.db, clinic.id, ev.to, "unanswered", reason, ctx.now?.() ?? Date.now());
}

/** Staff replied from the WhatsApp Business app: record it and let staff carry on. */
function handleEcho(ctx: AppCtx, clinic: ClinicProfile, ev: Extract<InboundEvent, { kind: "echo" }>) {
  const now = ctx.now?.() ?? Date.now();
  const patient = getOrCreatePatient(ctx.db, clinic.id, ev.to);
  addMessage(ctx.db, clinic.id, ev.to, "staff", ev.text, now);
  setPausedUntil(ctx.db, clinic.id, ev.to, Math.max(patient.paused_until, now + clinic.botPauseHours * HOUR));
}

async function handleMessage(ctx: AppCtx, clinic: ClinicProfile, ev: Extract<InboundEvent, { kind: "message" }>, complete: () => void, received: number) {
  const { db } = ctx;
  const now = ctx.now?.() ?? Date.now();
  const waId = ev.from;
  const patient = getOrCreatePatient(db, clinic.id, waId, ev.name);
  touchInbound(db, clinic.id, waId, Math.max(patient.last_inbound_at, Math.min(received, ev.timestamp)));
  // A message in an Indian script tells us the patient's language; English letters don't.
  const typed = ev.text ? scriptLanguage(ev.text, clinic.languages, patient.language) : undefined;
  if (typed && typed !== patient.language) {
    setPatientLanguage(db, clinic.id, waId, typed);
    patient.language = typed;
  }
  const lang = (): Lang => languageFor(clinic.languages, patient.language);

  // Buttons from reminders ("CONFIRM:<id>[:version]", "RESCHEDULE:<id>[:version]") and from
  // follow-up reminders ("FOLLOWUP_BOOK:<id>", "FOLLOWUP_NO:<id>", follow-up ids).
  let text = (ev.text ?? "").trim();
  const mode = pilotMode(db, clinic, now);
  const stillAllowed = () => {
    const current = pilotMode(db, clinic, ctx.now?.() ?? Date.now());
    return !current.manual && current.pilot?.revision === mode.pilot?.revision;
  };
  const routeToStaff = async () => {
    if (!hasOpenHandover(db, clinic.id, waId)) {
      const ids = queueHandover(db, clinic, waId, "unanswered", "Pilot requires staff handling. Review this chat and any recent booking.", now);
      await sendQueued(ctx, ids, now);
    }
  };
  const staffOnly = mode.manual || ev.staffOnly || (mode.pilot && ev.buttonPayload?.startsWith("FOLLOWUP_"));
  if (staffOnly && !urgentCue(text)) {
    addMessage(db, clinic.id, waId, "patient", (text || ev.buttonPayload || `[${MEDIA_LABEL[ev.type] ?? ev.type}]`).slice(0, 2000), now);
    return routeToStaff();
  }
  if (!staffOnly && ev.buttonPayload?.startsWith("FOLLOWUP_")) {
    const [action, idStr] = ev.buttonPayload.split(":");
    const fu = getFollowUp(db, Number(idStr));
    if (fu && fu.clinic_id === clinic.id && fu.wa_id === waId) {
      if (action === "FOLLOWUP_NO") {
        setFollowUpStatus(db, fu.id, "declined", now);
        addMessage(db, clinic.id, waId, "patient", "[Not now: follow-up]", now);
        if (patient.paused_until > now) return;
        await reply(ctx, clinic, waId, messages(lang()).followUpNo);
        return;
      }
      if (action === "FOLLOWUP_BOOK") {
        setFollowUpStatus(db, fu.id, "accepted", now);
        text = `I would like to book my ${fu.rule_name} (for ${fu.patient_name}).`;
      }
    }
  } else if (!staffOnly && ev.buttonPayload) {
    const [action, idStr, version = "0"] = ev.buttonPayload.split(":");
    const appt = getAppointment(db, Number(idStr));
    const mine = appt && appt.clinic_id === clinic.id && appt.wa_id === waId;
    // A reminder for the old time cannot confirm or move the new one.
    if (mine && (action === "CONFIRM" || action === "RESCHEDULE") && (
      String(appt.schedule_version) !== version || appt.start_at <= now || !matchesCalendar(appt, clinic) ||
      (appt.status !== "booked" && appt.status !== "confirmed")
    )) {
      failedChange(db, clinic.id, now);
      addMessage(db, clinic.id, waId, "system", `Ignored an outdated reminder button for visit #${appt.id}.`, now);
      return;
    }
    if (action === "CONFIRM" && mine) {
      setAppointmentStatus(db, appt.id, "confirmed");
      addMessage(db, clinic.id, waId, "patient", `[Confirmed appointment #${appt.id}]`, now);
      await reply(ctx, clinic, waId, messages(lang()).confirmed(friendly(appt.date, appt.time)));
      return;
    }
    if (action === "RESCHEDULE" && mine) {
      text = `I want to reschedule my appointment #${appt.id} (${appt.patient_name}, ${friendly(appt.date, appt.time)}).`;
    }
  }

  // Voice notes: turn them into text and carry on as if the patient had typed it.
  let voiceFailed = false;
  if (!mode.pilot && !text && ev.type === "audio" && ev.mediaId) {
    const heard = await transcribeVoiceNote(ctx, clinic, waId, ev.mediaId, ev.mimeType ?? "audio/ogg", now);
    if (heard) {
      text = VOICE_PREFIX + heard.text;
      const spoken = fromLocale(heard.language) ?? scriptLanguage(heard.text, clinic.languages, patient.language);
      if (spoken && spoken !== patient.language) {
        setPatientLanguage(db, clinic.id, waId, spoken);
        patient.language = spoken;
      }
    }
    else voiceFailed = !!ctx.transcriber && clinic.voiceNotes;
  }

  if (!text) {
    const label = MEDIA_LABEL[ev.type];
    if (!label) return; // stickers, reactions and other events need no reply
    addMessage(db, clinic.id, waId, "patient", `[${label}]`, now);
    if (patient.paused_until > now) return;
    const reason = voiceFailed ? "Patient sent a voice note that could not be turned into text. Please listen to it and call back."
      : `Patient sent a ${label}. Please check and call back.`;
    const body = voiceFailed ? messages(lang()).voiceFailed : messages(lang()).media(label);
    const ids = db.transaction(() => [
      ...queueHandover(db, clinic, waId, "unanswered", reason, now), queueText(db, clinic.id, waId, body, now),
    ])();
    return sendQueued(ctx, ids, now);
  }

  const recordText = () => addMessage(db, clinic.id, waId, "patient", text.slice(0, 2000), now);
  // Even during staff takeover or rate limiting, give a fixed emergency direction
  // and persist every recipient before the first network request.
  const escalate = async (urgent: boolean, recorded = false) => {
    const ids = db.transaction(() => {
      if (!recorded) recordText();
      const reason = urgent ? "Possible emergency. Check the chat and contact the patient immediately." : "Reply limit reached. Check the chat and call back.";
      const body = urgent ? emergencyNotice(lang()) : messages(lang()).fallback + "\n\n" + emergencyNotice(lang());
      const paused = getPatient(db, clinic.id, waId)?.paused_until ?? 0;
      setPausedUntil(db, clinic.id, waId, Math.max(paused, now + clinic.botPauseHours * HOUR));
      const ids = [queueText(db, clinic.id, waId, body, now, urgent),
        ...queueHandover(db, clinic, waId, urgent ? "urgent" : "unanswered", reason, now)];
      complete();
      return ids;
    })();
    await sendQueued(ctx, ids, now);
  };
  if (urgentCue(text)) return escalate(true);
  recordText();
  if ((getPatient(db, clinic.id, waId)?.paused_until ?? Infinity) > now) return; // staff are handling this chat

  if (countBotRepliesSince(db, clinic.id, waId, now - HOUR) >= config.aiMaxRepliesPerPatientPerHour) {
    return escalate(false, true);
  }

  const result = await runReceptionist({
    client: ctx.ai, db, clinic: mode.pilot ? pilotProfile(clinic) : clinic, waId, stillAllowed,
    history: recentMessages(db, clinic.id, waId, 20), now, language: patient.language,
    onError: err => ctx.log?.("AI error", err),
  });

  const current = getPatient(db, clinic.id, waId);
  if (!current) return;
  if (result.handovers.some(h => h.kind === "urgent")) {
    await escalate(true, true);
  } else if (!stillAllowed()) {
    return routeToStaff();
  } else if (current.paused_until <= now) {
    const queuedAt = ctx.now?.() ?? Date.now();
    const ids = db.transaction(() => {
      const ids = result.reply ? [queueText(db, clinic.id, waId, result.reply, queuedAt)] : [];
      for (const h of result.handovers) {
        ids.push(...queueHandover(db, clinic, waId, h.kind, h.reason, queuedAt));
        if (PAUSE_KINDS.has(h.kind)) setPausedUntil(db, clinic.id, waId, queuedAt + clinic.botPauseHours * HOUR);
      }
      return ids;
    })();
    await sendQueued(ctx, ids, queuedAt);
  }
  // An in-place move keeps its deposit. For separate cancellations and new bookings,
  // process cancellations before creating links so a paid deposit can be reused.
  for (const id of result.cancelled) await afterCancel(ctx, clinic, id, now);
  await sendDepositLinks(ctx, clinic, result.booked, now);
}

/**
 * Downloads a voice note and returns what the patient said, or undefined when voice notes are off
 * for this clinic, the per-patient hourly limit is reached, or download or transcription fails
 * (Sarvam's quick API takes recordings of about 30 seconds; longer ones fail).
 */
async function transcribeVoiceNote(
  ctx: AppCtx, clinic: ClinicProfile, waId: string, mediaId: string, mimeType: string, now: number,
): Promise<{ text: string; language?: string } | undefined> {
  if (!ctx.transcriber || !clinic.voiceNotes || !ctx.sender.downloadMedia) return undefined;
  if (countPatientMessagesLike(ctx.db, clinic.id, waId, VOICE_PREFIX, now - HOUR) >= config.voiceMaxPerPatientPerHour) {
    ctx.log?.(`Voice note limit reached for ${clinic.id}:${waId}`);
    return undefined;
  }
  try {
    const media = await ctx.sender.downloadMedia(clinic, mediaId);
    const { text, language } = await ctx.transcriber.transcribe(media.data, media.mimeType || mimeType);
    recordUsage(ctx.db, clinic.id, "voice_notes", 1, now);
    recordUsage(ctx.db, clinic.id, "voice_seconds", audioSeconds(media.data), now);
    return text ? { text: text.slice(0, 2000), language } : undefined;
  } catch (err) {
    ctx.log?.(`Voice note could not be transcribed for ${clinic.id}:${waId}`, err);
    return undefined;
  }
}
