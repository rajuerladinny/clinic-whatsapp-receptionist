import { pilotFor } from "./pilot.js";
import { type Lang, languageFor, messages, templateLanguage } from "./i18n.js";
import type { ClinicProfile } from "./clinic.js";
import {
  type Appointment, type FollowUp, addMessage, cancelFollowUp, getPatient, hasOpenHandover, pendingFollowUpsDueBy,
  saveFollowUp, setFollowUpStatus, upcomingForPatient,
} from "./db.js";
import type { AppCtx } from "./handler.js";
import { addDays, dayLabel, localParts } from "./time.js";

const HOUR = 60 * 60 * 1000;
// WhatsApp lets businesses send free-form messages for 24 hours after the patient's last message.
const SERVICE_WINDOW_MS = 23.5 * HOUR;
// If a follow-up could not go out on its day (server down, staff handling the chat), it is
// still sent for this many days; after that it would come out of the blue, so it is skipped.
export const FOLLOW_UP_GRACE_DAYS = 14;
const SEND_UNTIL_HOUR = 20;

type Rule = ClinicProfile["followUps"]["rules"][number];

/** The rule for a visit: the first whose words appear in the booking reason, else the default. */
export function chooseRule(clinic: ClinicProfile, reason: string): Rule | undefined {
  const { rules, defaultRule } = clinic.followUps;
  const text = reason.toLowerCase();
  return rules.find((r) => r.match.some((w) => text.includes(w.toLowerCase())))
    ?? rules.find((r) => r.name === defaultRule);
}

/**
 * Plans the follow-up for a visit marked Came. `ruleName` undefined means "pick from the
 * clinic's rules"; "none" means no follow-up. Returns the saved follow-up, if any.
 */
export function planFollowUp(
  ctx: Pick<AppCtx, "db">, clinic: ClinicProfile, appt: Appointment, now: number, ruleName?: string,
): FollowUp | undefined {
  if (clinic.staffPhones.includes(appt.wa_id)) return undefined;
  const rule = ruleName === undefined
    ? chooseRule(clinic, appt.reason)
    : clinic.followUps.rules.find((r) => r.name === ruleName);
  if (!rule) {
    cancelFollowUp(ctx.db, appt.id, now);
    return undefined;
  }
  return saveFollowUp(ctx.db, appt, rule.name, addDays(appt.date, rule.afterDays), now);
}

/** "Thu 17 Jun", with the year when it is not this year. */
export function dueLabel(date: string, today: string): string {
  return date.slice(0, 4) === today.slice(0, 4) ? dayLabel(date) : `${dayLabel(date)} ${date.slice(0, 4)}`;
}

export function followUpText(clinic: ClinicProfile, name: string, ruleName: string, lang: Lang = clinic.languages[0]): string {
  return messages(lang).followUp(name, ruleName, clinic.name);
}

/** Runs every minute from the scheduler: sends the follow-ups that are due today. */
export async function runFollowUps(ctx: AppCtx, clinics: Map<string, ClinicProfile>, now: number): Promise<void> {
  // Clinic dates can be a day ahead of UTC, so fetch up to tomorrow's UTC date and check each.
  const utcTomorrow = addDays(new Date(now).toISOString().slice(0, 10), 1);
  for (const fu of pendingFollowUpsDueBy(ctx.db, utcTomorrow)) {
    const clinic = clinics.get(fu.clinic_id);
    if (clinic && !pilotFor(ctx.db, clinic.id)) await maybeSend(ctx, clinic, fu, now);
  }
}

async function maybeSend(ctx: AppCtx, clinic: ClinicProfile, fu: FollowUp, now: number) {
  const local = localParts(now, clinic.timezone);
  if (fu.due_date > local.date) return;
  if (fu.due_date < addDays(local.date, -FOLLOW_UP_GRACE_DAYS)) {
    setFollowUpStatus(ctx.db, fu.id, "skipped", now);
    return;
  }
  if (local.hour < clinic.followUps.sendHour || local.hour >= SEND_UNTIL_HOUR) return;
  // Already coming in: no need to ask.
  if (upcomingForPatient(ctx.db, clinic.id, fu.wa_id, now).length > 0) {
    setFollowUpStatus(ctx.db, fu.id, "skipped", now);
    return;
  }
  const patient = getPatient(ctx.db, clinic.id, fu.wa_id);
  if (!patient) return;
  // Staff are talking to this patient: wait until they are done.
  if (patient.paused_until > now || hasOpenHandover(ctx.db, clinic.id, fu.wa_id)) return;

  setFollowUpStatus(ctx.db, fu.id, "sent", now);
  const name = patient.name || fu.patient_name;
  const lang = languageFor(clinic.languages, patient.language);
  const m = messages(lang);
  const text = followUpText(clinic, name, fu.rule_name, lang);
  const payloads = [`FOLLOWUP_BOOK:${fu.id}`, `FOLLOWUP_NO:${fu.id}`];
  try {
    if (now - patient.last_inbound_at < SERVICE_WINDOW_MS) {
      await ctx.sender.sendButtons(clinic, fu.wa_id, text, [
        { id: payloads[0], title: m.button("book") },
        { id: payloads[1], title: m.button("notNow") },
      ]);
    } else {
      await ctx.sender.sendTemplate(clinic, fu.wa_id, clinic.templates.followUp, [name, fu.rule_name, clinic.name], payloads, templateLanguage(clinic.templates, lang));
    }
    addMessage(ctx.db, clinic.id, fu.wa_id, "bot", text, now);
  } catch (err) {
    setFollowUpStatus(ctx.db, fu.id, "failed", now); // not retried, so a broken template cannot spam
    ctx.log?.(`Follow-up ${fu.id} failed`, err);
  }
}

/** Dashboard wording for a follow-up. */
export function followUpNote(fu: FollowUp | undefined, today: string): string {
  if (!fu || fu.status === "cancelled") return "No follow-up";
  switch (fu.status) {
    case "pending": return `Follow-up: ${fu.rule_name}, ${dueLabel(fu.due_date, today)}`;
    case "sent": return `Follow-up sent: ${fu.rule_name}`;
    case "accepted": return `Follow-up: patient asked to book`;
    case "declined": return `Follow-up: patient said not now`;
    case "skipped": return `Follow-up not sent (already booked, or too late)`;
    case "failed": return `Follow-up could not be sent`;
  }
}
