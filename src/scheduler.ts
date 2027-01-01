import { pilotFor, pilotMode } from "./pilot.js";
import { doctorLabel } from "./doctors.js";
import { type Lang, languageFor, messages, templateLanguage } from "./i18n.js";
import type { ClinicProfile } from "./clinic.js";
import {
  type Appointment, activeAppointmentsBetween, addMessage, allClinics, appointmentsOn, attendedWithoutReview,
  dueSummaryRecipients, recordSummaryResult, dayStats, getPatient, hasOpenHandover, lastReviewSentAt, recordReview, setReviewStatus,
  type ReminderKind, getAppointment, matchesCalendar, recordReminderResult,
} from "./db.js";
import { awaitingDeposit, releaseUnpaidHolds } from "./deposits.js";
import { runFollowUps } from "./followups.js";
import { resumeNotifications } from "./notifications.js";
import { type AppCtx, dashboardLink, processInbox } from "./handler.js";
import { addDays, dayLabel, friendly, localParts, localToUtc } from "./time.js";
import { WhatsAppSendError } from "./whatsapp.js";

const HOUR = 60 * 60 * 1000;
// WhatsApp lets businesses send free-form messages for 24 hours after the patient's last message.
const SERVICE_WINDOW_MS = 23.5 * HOUR;
// Do not send a reminder for an appointment booked only a short while before.
const MIN_LEAD_FOR_REMINDER_MS = 3 * HOUR;
// A review request is not sent later than this after the appointment (for example if
// staff mark the visit days later): by then it would feel out of the blue.
export const REVIEW_MAX_AGE_MS = 72 * HOUR;
const DAY = 24 * HOUR;

// A bad request, invalid credentials or missing template needs intervention. Treat
// transport errors, timeouts, rate limits and provider outages as transient.
function failureState(error: unknown, failures: number, now: number, deadline: number) {
  const permanent = error instanceof WhatsAppSendError && error.status >= 400 &&
    error.status < 500 && ![408, 425, 429].includes(error.status);
  return permanent || failures + 1 >= 3 || now + 60_000 >= deadline ? "failed" : "retrying";
}

// One scheduler per database. Share the guard with manual runs while network calls are pending.
const running = new WeakSet<AppCtx["db"]>();

/** Runs every minute: sends due reminders, review requests, follow-ups and the nightly summary. Safe to run repeatedly. */
export async function runScheduler(ctx: AppCtx, now = ctx.now?.() ?? Date.now()): Promise<void> {
  if (running.has(ctx.db)) return;
  running.add(ctx.db);
  // The inbox has its own per-chat claims. A slow model call must not block the next reminder tick.
  await Promise.all([processInbox(ctx), runTick(ctx, now).finally(() => running.delete(ctx.db))]);
}

async function runTick(ctx: AppCtx, now: number) {
  await resumeNotifications(ctx, now);
  const clinics = new Map(allClinics(ctx.db).map((c) => [c.id, c]));
  await releaseUnpaidHolds(ctx, clinics, now);

  for (const appt of activeAppointmentsBetween(ctx.db, now, now + 40 * HOUR)) {
    const clinic = clinics.get(appt.clinic_id);
    if (!clinic) continue;
    if (awaitingDeposit(ctx.db, appt.id)) continue; // not booked for sure until the advance is paid
    const local = localParts(now, clinic.timezone);
    if (appt.start_at <= now) continue;
    const tomorrow = addDays(local.date, 1);
    const late = (appt.moved_at ?? appt.created_at) > appt.start_at - MIN_LEAD_FOR_REMINDER_MS;
    if (late || !matchesCalendar(appt, clinic)) {
      for (const kind of ["evening", "short"] as const) {
        if (appt[`${kind}_reminder_state`] === "pending") recordReminderResult(ctx.db, appt, kind, "skipped");
      }
      continue;
    }
    if (appt.date === tomorrow && local.hour >= clinic.eveningReminderHour) {
      await sendReminder(ctx, clinic, appt, "evening", now);
    } else if (appt.date === local.date) {
      // Never send yesterday's reminder late. Escalate if the retry window closed during downtime.
      if (appt.evening_reminder_state === "retrying") recordReminderResult(ctx.db, appt, "evening", "failed", false, now);
      if (appt.evening_reminder_state === "pending") recordReminderResult(ctx.db, appt, "evening", "skipped");
    }
    if (appt.start_at - now <= 2 * HOUR) {
      await sendReminder(ctx, clinic, appt, "short", now);
    }
  }

  for (const appt of attendedWithoutReview(ctx.db, now - REVIEW_MAX_AGE_MS, now)) {
    const clinic = clinics.get(appt.clinic_id);
    if (clinic && !pilotFor(ctx.db, clinic.id)) await maybeAskForReview(ctx, clinic, appt, now);
  }

  await runFollowUps(ctx, clinics, now);

  for (const clinic of clinics.values()) {
    const local = localParts(now, clinic.timezone);
    if (!pilotFor(ctx.db, clinic.id) && local.hour >= clinic.dailySummaryHour) {
      await sendDailySummary(ctx, clinic, local.date, now);
    }
  }
}

async function sendReminder(ctx: AppCtx, clinic: ClinicProfile, appt: Appointment, which: ReminderKind, now: number) {
  // A previous send in this tick may have awaited the network while this visit changed.
  const current = getAppointment(ctx.db, appt.id);
  if (!current || current.clinic_id !== clinic.id || current.wa_id !== appt.wa_id ||
      current.schedule_version !== appt.schedule_version ||
      (current.status !== "booked" && current.status !== "confirmed")) return;
  const state = current[`${which}_reminder_state`];
  if (state !== "pending" && state !== "retrying") return;
  const { pilot, manual } = pilotMode(ctx.db, clinic, now);
  const key = [clinic.id, appt.id, appt.schedule_version, which] as const;
  if (pilot && now >= pilot.started_at && now < pilot.ends_at) {
    ctx.db.prepare(`INSERT OR IGNORE INTO pilot_reminders
      (clinic_id, appointment_id, version, kind, due_at) VALUES (?, ?, ?, ?, ?)`).run(...key, now);
  }
  if (manual) return;
  const match = "WHERE clinic_id = ? AND appointment_id = ? AND version = ? AND kind = ?";
  const ref = appt.schedule_version ? `${appt.id}:${appt.schedule_version}` : String(appt.id);
  const when = friendly(appt.date, appt.time);
  // With several doctors, say whose appointment it is (inside the clinic value, so the approved template still fits).
  const doctor = doctorLabel(clinic, appt.doctor_id);
  const where = doctor ? `${clinic.name} (${doctor})` : clinic.name;
  const patient = getPatient(ctx.db, clinic.id, appt.wa_id);
  const lang = languageFor(clinic.languages, patient?.language);
  const m = messages(lang);
  const text = m.reminder(appt.patient_name, where, when, which === "short");
  let providerId: string | void;
  if (pilot) ctx.db.prepare("UPDATE pilot_reminders SET sending = 1 " + match).run(...key);
  try {
    if (patient && now - patient.last_inbound_at < SERVICE_WINDOW_MS) {
      // Chat window is open: free-form buttons, no template charge.
      providerId = await ctx.sender.sendButtons(clinic, appt.wa_id, text, [
        { id: `CONFIRM:${ref}`, title: m.button("confirm") },
        { id: `RESCHEDULE:${ref}`, title: m.button("reschedule") },
      ]);
    } else {
      providerId = await ctx.sender.sendTemplate(
        clinic, appt.wa_id, clinic.templates.reminder,
        [appt.patient_name, where, when],
        [`CONFIRM:${ref}`, `RESCHEDULE:${ref}`], templateLanguage(clinic.templates, lang),
      );
    }
  } catch (err) {
    if (pilot) ctx.db.prepare("UPDATE pilot_reminders SET sending = 0 " + match).run(...key);
    const deadline = which === "short" ? appt.start_at : localToUtc(appt.date, "00:00", clinic.timezone);
    const result = failureState(err, current[`${which}_reminder_failures`], now, deadline);
    recordReminderResult(ctx.db, appt, which, result, true, now);
    ctx.log?.(`Reminder failed for appointment ${appt.id}`, err);
    return;
  }
  // Provider acceptance is distinct from delivery. A later chat-log error must not cause a resend.
  ctx.db.transaction(() => {
    recordReminderResult(ctx.db, appt, which, "accepted");
    if (pilot) {
      const delivered = providerId && ctx.db.prepare("SELECT 1 FROM inbox WHERE clinic_id = ? AND event_id = ?")
        .get(clinic.id, "delivered:" + providerId);
      ctx.db.prepare("UPDATE pilot_reminders SET sending = 0, accepted = 1, provider_id = ?, delivered = ? " + match)
        .run(providerId || null, Number(!!delivered), ...key);
    }
  })();
  addMessage(ctx.db, clinic.id, appt.wa_id, "bot", text, now);
}

/** Message text for a review request (also saved in the chat, so staff can see it). */
export function reviewText(clinic: ClinicProfile, name: string, link: string, lang: Lang = clinic.languages[0]): string {
  return messages(lang).review(name, clinic.name, link);
}

/**
 * Asks a patient who came for a Google review, once the visit is a few hours old.
 * Waits (does not skip) while staff are handling the chat or outside sending hours,
 * and asks the same patient at most once per `repeatAfterDays`.
 */
async function maybeAskForReview(ctx: AppCtx, clinic: ClinicProfile, appt: Appointment, now: number) {
  const cfg = clinic.reviews;
  if (!cfg.link) return; // review requests are off for this clinic
  if (now < appt.start_at + cfg.delayHours * HOUR) return;
  const hour = localParts(now, clinic.timezone).hour;
  if (hour < cfg.sendFromHour || hour >= cfg.sendUntilHour) return;
  if (clinic.staffPhones.includes(appt.wa_id)) return;
  const patient = getPatient(ctx.db, clinic.id, appt.wa_id);
  if (!patient) return;
  // Staff are talking to this patient: wait until they are done, then ask as usual.
  if (patient.paused_until > now || hasOpenHandover(ctx.db, clinic.id, appt.wa_id)) return;

  const last = lastReviewSentAt(ctx.db, clinic.id, appt.wa_id);
  if (last !== undefined && now - last < cfg.repeatAfterDays * DAY) {
    recordReview(ctx.db, appt, "skipped_recent", now);
    return;
  }
  if (!recordReview(ctx.db, appt, "sent", now)) return; // already decided

  const name = patient.name || appt.patient_name;
  const lang = languageFor(clinic.languages, patient.language);
  const text = reviewText(clinic, name, cfg.link, lang);
  try {
    if (now - patient.last_inbound_at < SERVICE_WINDOW_MS) {
      await ctx.sender.sendText(clinic, appt.wa_id, text);
    } else {
      await ctx.sender.sendTemplate(clinic, appt.wa_id, clinic.templates.reviewRequest, [name, clinic.name, cfg.link], [], templateLanguage(clinic.templates, lang));
    }
    addMessage(ctx.db, clinic.id, appt.wa_id, "bot", text, now);
  } catch (err) {
    setReviewStatus(ctx.db, appt.id, "failed"); // not retried, so a broken template cannot spam
    ctx.log?.(`Review request failed for appointment ${appt.id}`, err);
  }
}

export async function sendDailySummary(ctx: AppCtx, clinic: ClinicProfile, date: string, now = ctx.now?.() ?? Date.now()) {
  const due = dueSummaryRecipients(ctx.db, clinic, date);
  if (!due.length) return;
  const start = localToUtc(date, "00:00", clinic.timezone);
  const end = localToUtc(addDays(date, 1), "00:00", clinic.timezone);
  const s = dayStats(ctx.db, clinic.id, date, start, end);
  const tomorrow = appointmentsOn(ctx.db, clinic.id, addDays(date, 1)).length;
  const params = [
    dayLabel(date),
    String(s.enquiries),
    String(s.bookingsMade),
    String(s.appointmentsToday),
    String(s.noShows),
    String(s.unanswered),
    String(tomorrow),
    dashboardLink(ctx.db, clinic),
  ];
  for (const { phone, failures } of due) {
    try {
      await ctx.sender.sendTemplate(clinic, phone, clinic.templates.dailySummary, params);
    } catch (err) {
      recordSummaryResult(ctx.db, clinic.id, date, phone, failureState(err, failures, now, end));
      ctx.log?.(`Daily summary failed for ${clinic.id}`, err);
      continue;
    }
    recordSummaryResult(ctx.db, clinic.id, date, phone, "accepted");
  }
}

export function startScheduler(ctx: AppCtx): NodeJS.Timeout {
  const tick = async () => {
    try {
      await runScheduler(ctx);
    } catch (err) {
      ctx.log?.("Scheduler error", err);
    }
  };
  void tick();
  return setInterval(tick, 60 * 1000);
}
