import { clinicUsesLogins } from "./auth.js";
import { type MessagesClient, runReceptionist } from "./ai.js";
import { type Lang, fromLocale, languageFor, messages, scriptLanguage } from "./i18n.js";
import type { ClinicProfile } from "./clinic.js";
import { config } from "./config.js";
import {
  type Db, addHandover, addMessage, clinicByPhoneNumberId, countBotRepliesSince, countPatientMessagesLike, getAppointment,
  getFollowUp, getOrCreatePatient, getPatient, markSeen, matchesCalendar, recentMessages, setAppointmentStatus, setFollowUpStatus,
  setPatientLanguage, setPausedUntil, touchInbound,
} from "./db.js";
import { friendly } from "./time.js";
import { afterCancel, sendDepositLinks } from "./deposits.js";
import type { PaymentGateway } from "./razorpay.js";
import { audioSeconds, recordUsage } from "./costs.js";
import { type Transcriber, VOICE_PREFIX } from "./voice.js";
import type { InboundEvent, WhatsAppSender } from "./whatsapp.js";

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

const queues = new WeakMap<Db, Map<string, Promise<void>>>();
/** Handle messages from one chat one at a time, in order. */
function serial(db: Db, key: string, job: () => Promise<void>): Promise<void> {
  const chains = queues.get(db) ?? new Map<string, Promise<void>>();
  queues.set(db, chains);
  const next = (chains.get(key) ?? Promise.resolve()).then(job, job);
  chains.set(key, next);
  const clear = () => { if (chains.get(key) === next) chains.delete(key); };
  void next.then(clear, clear);
  return next;
}

/**
 * Dashboard link for WhatsApp alerts and the nightly summary. Once the clinic uses personal
 * sign-ins the link carries no key: whoever opens it signs in first.
 */
export function dashboardLink(db: Db, clinic: ClinicProfile, waId?: string): string {
  const base = `${config.publicBaseUrl}/dashboard/${clinic.id}${waId ? `/chat/${waId}` : ""}`;
  return clinicUsesLogins(db, clinic.id) ? base : `${base}?k=${clinic.dashboardKey}`;
}

export async function handleEvent(ctx: AppCtx, ev: InboundEvent): Promise<void> {
  const clinic = clinicByPhoneNumberId(ctx.db, ev.phoneNumberId);
  if (!clinic) {
    ctx.log?.(`No clinic for phone_number_id ${ev.phoneNumberId}; ignoring`);
    return;
  }
  if (!markSeen(ctx.db, ev.id)) return; // duplicate delivery
  if (ev.kind === "failed") return handleFailed(ctx, clinic, ev);
  const waId = ev.kind === "echo" ? ev.to : ev.from;
  await serial(ctx.db, `${clinic.id}:${waId}`, () =>
    ev.kind === "echo" ? handleEcho(ctx, clinic, ev) : handleMessage(ctx, clinic, ev),
  );
}

/**
 * A message we sent was not delivered. Log it, and note it in the patient's chat so staff
 * see it on the dashboard (staff numbers get no chat of their own, so only the log has it).
 */
function handleFailed(ctx: AppCtx, clinic: ClinicProfile, ev: Extract<InboundEvent, { kind: "failed" }>) {
  ctx.log?.(`WhatsApp delivery failed for ${clinic.id} to +${ev.to}: (${ev.code}) ${ev.title}`);
  if (!ev.to || clinic.staffPhones.includes(ev.to) || !getPatient(ctx.db, clinic.id, ev.to)) return;
  const reason = `WhatsApp could not deliver a message (${ev.code}: ${ev.title}). Please call the patient.`;
  addMessage(ctx.db, clinic.id, ev.to, "system", reason, ctx.now?.() ?? Date.now());
  addHandover(ctx.db, clinic.id, ev.to, "unanswered", reason);
}

/** Staff replied from the WhatsApp Business app: record it and let staff carry on. */
async function handleEcho(ctx: AppCtx, clinic: ClinicProfile, ev: Extract<InboundEvent, { kind: "echo" }>) {
  const now = ctx.now?.() ?? Date.now();
  getOrCreatePatient(ctx.db, clinic.id, ev.to);
  addMessage(ctx.db, clinic.id, ev.to, "staff", ev.text, now);
  setPausedUntil(ctx.db, clinic.id, ev.to, now + clinic.botPauseHours * HOUR);
}

async function handleMessage(ctx: AppCtx, clinic: ClinicProfile, ev: Extract<InboundEvent, { kind: "message" }>) {
  const { db } = ctx;
  const now = ctx.now?.() ?? Date.now();
  const waId = ev.from;
  const patient = getOrCreatePatient(db, clinic.id, waId, ev.name);
  touchInbound(db, clinic.id, waId, now);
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
  if (ev.buttonPayload?.startsWith("FOLLOWUP_")) {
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
  } else if (ev.buttonPayload) {
    const [action, idStr, version = "0"] = ev.buttonPayload.split(":");
    const appt = getAppointment(db, Number(idStr));
    const mine = appt && appt.clinic_id === clinic.id && appt.wa_id === waId;
    // A reminder for the old time cannot confirm or move the new one.
    if (mine && (action === "CONFIRM" || action === "RESCHEDULE") && (
      String(appt.schedule_version) !== version || appt.start_at <= now || !matchesCalendar(appt, clinic) ||
      (appt.status !== "booked" && appt.status !== "confirmed")
    )) {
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
  if (!text && ev.type === "audio" && ev.mediaId) {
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
    if (voiceFailed) {
      await raiseHandover(ctx, clinic, waId, patient.name, "unanswered", "Patient sent a voice note that could not be turned into text. Please listen to it and call back.");
      await reply(ctx, clinic, waId, messages(lang()).voiceFailed);
      return;
    }
    await raiseHandover(ctx, clinic, waId, patient.name, "unanswered", `Patient sent a ${label}. Please check and call back.`);
    await reply(ctx, clinic, waId, messages(lang()).media(label));
    return;
  }

  addMessage(db, clinic.id, waId, "patient", text.slice(0, 2000), now);
  if (patient.paused_until > now) return; // staff are handling this chat

  if (countBotRepliesSince(db, clinic.id, waId, now - HOUR) >= config.aiMaxRepliesPerPatientPerHour) {
    ctx.log?.(`Rate limit reached for ${clinic.id}:${waId}`);
    return;
  }

  let result;
  try {
    result = await runReceptionist({
      client: ctx.ai, db, clinic, waId, history: recentMessages(db, clinic.id, waId, 20), now, language: patient.language,
    });
  } catch (err) {
    ctx.log?.("AI error", err);
    result = { reply: messages(lang()).fallback, handovers: [{ kind: "unanswered", reason: "AI service error" }], booked: [], cancelled: [] };
  }

  if (result.reply) await reply(ctx, clinic, waId, result.reply);
  // An in-place move keeps its deposit. For separate cancellations and new bookings,
  // process cancellations before creating links so a paid deposit can be reused.
  for (const id of result.cancelled) await afterCancel(ctx, clinic, id, now);
  await sendDepositLinks(ctx, clinic, result.booked, now);
  for (const h of result.handovers) {
    await raiseHandover(ctx, clinic, waId, patient.name, h.kind, h.reason);
    if (PAUSE_KINDS.has(h.kind)) setPausedUntil(db, clinic.id, waId, now + clinic.botPauseHours * HOUR);
  }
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

async function reply(ctx: AppCtx, clinic: ClinicProfile, waId: string, text: string) {
  try {
    await ctx.sender.sendText(clinic, waId, text);
    addMessage(ctx.db, clinic.id, waId, "bot", text, ctx.now?.() ?? Date.now());
  } catch (err) {
    ctx.log?.(`Send failed to ${waId}`, err);
  }
}

export async function raiseHandover(
  ctx: AppCtx, clinic: ClinicProfile, waId: string, name: string | null, kind: string, reason: string,
) {
  addHandover(ctx.db, clinic.id, waId, kind, reason);
  const who = name ? `${name} (+${waId})` : `+${waId}`;
  const label = kind === "urgent" ? `URGENT: ${reason}` : reason;
  for (const staff of clinic.staffPhones) {
    try {
      await ctx.sender.sendTemplate(clinic, staff, clinic.templates.staffAlert, [who, label, dashboardLink(ctx.db, clinic, waId)]);
    } catch (err) {
      ctx.log?.(`Staff alert failed to ${staff}`, err);
    }
  }
}
