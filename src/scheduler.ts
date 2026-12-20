import { doctorLabel } from "./doctors.js";
import type { ClinicProfile } from "./clinic.js";
import {
  type Appointment, activeAppointmentsBetween, addMessage, allClinics, appointmentsOn, attendedWithoutReview,
  claimSummary, dayStats, getPatient, hasOpenHandover, lastReviewSentAt, markReminderSent, recordReview, setReviewStatus,
} from "./db.js";
import { awaitingDeposit, releaseUnpaidHolds } from "./deposits.js";
import { runFollowUps } from "./followups.js";
import { type AppCtx, dashboardLink } from "./handler.js";
import { addDays, dayLabel, friendly, localParts, localToUtc } from "./time.js";

const HOUR = 60 * 60 * 1000;
// WhatsApp lets businesses send free-form messages for 24 hours after the patient's last message.
const SERVICE_WINDOW_MS = 23.5 * HOUR;
// Do not send a reminder for an appointment booked only a short while before.
const MIN_LEAD_FOR_REMINDER_MS = 3 * HOUR;
// A review request is not sent later than this after the appointment (for example if
// staff mark the visit days later): by then it would feel out of the blue.
export const REVIEW_MAX_AGE_MS = 72 * HOUR;
const DAY = 24 * HOUR;

/** Runs every minute: sends due reminders, review requests, follow-ups and the nightly summary. Safe to run repeatedly. */
export async function runScheduler(ctx: AppCtx, now = ctx.now?.() ?? Date.now()): Promise<void> {
  const clinics = new Map(allClinics(ctx.db).map((c) => [c.id, c]));
  await releaseUnpaidHolds(ctx, clinics, now);

  for (const appt of activeAppointmentsBetween(ctx.db, now, now + 40 * HOUR)) {
    const clinic = clinics.get(appt.clinic_id);
    if (!clinic) continue;
    if (awaitingDeposit(ctx.db, appt.id)) continue; // not booked for sure until the advance is paid
    const local = localParts(now, clinic.timezone);
    const bookedLate = appt.created_at > appt.start_at - MIN_LEAD_FOR_REMINDER_MS;

    if (!appt.evening_reminder_sent && appt.date === addDays(local.date, 1) && local.hour >= clinic.eveningReminderHour) {
      if (!bookedLate) await sendReminder(ctx, clinic, appt, "evening", now);
      markReminderSent(ctx.db, appt.id, "evening");
    }
    if (!appt.short_reminder_sent && appt.start_at - now <= 2 * HOUR) {
      if (!bookedLate) await sendReminder(ctx, clinic, appt, "short", now);
      markReminderSent(ctx.db, appt.id, "short");
    }
  }

  for (const appt of attendedWithoutReview(ctx.db, now - REVIEW_MAX_AGE_MS, now)) {
    const clinic = clinics.get(appt.clinic_id);
    if (clinic) await maybeAskForReview(ctx, clinic, appt, now);
  }

  await runFollowUps(ctx, clinics, now);

  for (const clinic of clinics.values()) {
    const local = localParts(now, clinic.timezone);
    if (local.hour >= clinic.dailySummaryHour && claimSummary(ctx.db, clinic.id, local.date)) {
      await sendDailySummary(ctx, clinic, local.date);
    }
  }
}

async function sendReminder(ctx: AppCtx, clinic: ClinicProfile, appt: Appointment, which: "evening" | "short", now: number) {
  const when = friendly(appt.date, appt.time);
  // With several doctors, say whose appointment it is (inside the clinic value, so the approved template still fits).
  const doctor = doctorLabel(clinic, appt.doctor_id);
  const where = doctor ? `${clinic.name} (${doctor})` : clinic.name;
  const lead = which === "evening" ? "kal" : "aaj";
  const text =
    `Namaste ${appt.patient_name} 🙏\nReminder: ${where} mein aapka appointment ${lead} *${when}* par hai.\n` +
    `Your appointment at ${where} is on ${when}. Please confirm or reschedule.`;
  const patient = getPatient(ctx.db, clinic.id, appt.wa_id);
  try {
    if (patient && now - patient.last_inbound_at < SERVICE_WINDOW_MS) {
      // Chat window is open: free-form buttons, no template charge.
      await ctx.sender.sendButtons(clinic, appt.wa_id, text, [
        { id: `CONFIRM:${appt.id}`, title: "Confirm ✅" },
        { id: `RESCHEDULE:${appt.id}`, title: "Reschedule" },
      ]);
    } else {
      await ctx.sender.sendTemplate(
        clinic, appt.wa_id, clinic.templates.reminder,
        [appt.patient_name, where, when],
        [`CONFIRM:${appt.id}`, `RESCHEDULE:${appt.id}`],
      );
    }
    addMessage(ctx.db, clinic.id, appt.wa_id, "bot", text, now);
  } catch (err) {
    ctx.log?.(`Reminder failed for appointment ${appt.id}`, err);
  }
}

/** Message text for a review request (also saved in the chat, so staff can see it). */
export function reviewText(clinic: ClinicProfile, name: string, link: string): string {
  return (
    `Namaste ${name} 🙏\n${clinic.name} aane ke liye dhanyavaad. ` +
    `Kya aap Google par apna anubhav share karenge? Isse doosre patients ko sahi clinic chunne mein madad milti hai.\n` +
    `Thank you for visiting ${clinic.name}. Could you share your experience on Google? It takes a minute:\n${link}`
  );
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
  const text = reviewText(clinic, name, cfg.link);
  try {
    if (now - patient.last_inbound_at < SERVICE_WINDOW_MS) {
      await ctx.sender.sendText(clinic, appt.wa_id, text);
    } else {
      await ctx.sender.sendTemplate(clinic, appt.wa_id, clinic.templates.reviewRequest, [name, clinic.name, cfg.link]);
    }
    addMessage(ctx.db, clinic.id, appt.wa_id, "bot", text, now);
  } catch (err) {
    setReviewStatus(ctx.db, appt.id, "failed"); // not retried, so a broken template cannot spam
    ctx.log?.(`Review request failed for appointment ${appt.id}`, err);
  }
}

export async function sendDailySummary(ctx: AppCtx, clinic: ClinicProfile, date: string) {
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
  for (const staff of clinic.staffPhones) {
    try {
      await ctx.sender.sendTemplate(clinic, staff, clinic.templates.dailySummary, params);
    } catch (err) {
      ctx.log?.(`Daily summary failed to ${staff}`, err);
    }
  }
}

export function startScheduler(ctx: AppCtx): NodeJS.Timeout {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runScheduler(ctx);
    } catch (err) {
      ctx.log?.("Scheduler error", err);
    } finally {
      running = false;
    }
  };
  void tick();
  return setInterval(tick, 60 * 1000);
}
