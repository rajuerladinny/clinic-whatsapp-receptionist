import type { ClinicProfile } from "./clinic.js";
import {
  type Appointment, activeAppointmentsBetween, addMessage, allClinics, appointmentsOn, claimSummary, dayStats,
  getPatient, markReminderSent,
} from "./db.js";
import { type AppCtx, dashboardLink } from "./handler.js";
import { addDays, friendly, localParts, localToUtc } from "./time.js";

const HOUR = 60 * 60 * 1000;
// WhatsApp lets businesses send free-form messages for 24 hours after the patient's last message.
const SERVICE_WINDOW_MS = 23.5 * HOUR;
// Do not send a reminder for an appointment booked only a short while before.
const MIN_LEAD_FOR_REMINDER_MS = 3 * HOUR;

/** Runs every minute: sends due reminders and the nightly summary. Safe to run repeatedly. */
export async function runScheduler(ctx: AppCtx, now = ctx.now?.() ?? Date.now()): Promise<void> {
  const clinics = new Map(allClinics(ctx.db).map((c) => [c.id, c]));

  for (const appt of activeAppointmentsBetween(ctx.db, now, now + 40 * HOUR)) {
    const clinic = clinics.get(appt.clinic_id);
    if (!clinic) continue;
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

  for (const clinic of clinics.values()) {
    const local = localParts(now, clinic.timezone);
    if (local.hour >= clinic.dailySummaryHour && claimSummary(ctx.db, clinic.id, local.date)) {
      await sendDailySummary(ctx, clinic, local.date);
    }
  }
}

async function sendReminder(ctx: AppCtx, clinic: ClinicProfile, appt: Appointment, which: "evening" | "short", now: number) {
  const when = friendly(appt.date, appt.time);
  const lead = which === "evening" ? "kal" : "aaj";
  const text =
    `Namaste ${appt.patient_name} 🙏\nReminder: ${clinic.name} mein aapka appointment ${lead} *${when}* par hai.\n` +
    `Your appointment at ${clinic.name} is on ${when}. Please confirm or reschedule.`;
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
        [appt.patient_name, clinic.name, when],
        [`CONFIRM:${appt.id}`, `RESCHEDULE:${appt.id}`],
      );
    }
    addMessage(ctx.db, clinic.id, appt.wa_id, "bot", text, now);
  } catch (err) {
    ctx.log?.(`Reminder failed for appointment ${appt.id}`, err);
  }
}

export async function sendDailySummary(ctx: AppCtx, clinic: ClinicProfile, date: string) {
  const start = localToUtc(date, "00:00", clinic.timezone);
  const end = localToUtc(addDays(date, 1), "00:00", clinic.timezone);
  const s = dayStats(ctx.db, clinic.id, date, start, end);
  const tomorrow = appointmentsOn(ctx.db, clinic.id, addDays(date, 1)).length;
  const params = [
    friendly(date, "00:00").split(",")[0],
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
