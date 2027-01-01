import { z } from "zod";
import { type StaffUser, logActivity } from "./auth.js";
import type { ClinicProfile } from "./clinic.js";
import type { Db } from "./db.js";
import type { Lang } from "./i18n.js";
import type { CheckResult } from "./preflight.js";

interface Step { id: string; title: string; instruction: string }
interface Plan { languages: Lang[]; steps: Step[] }
type Settings = { publicBaseUrl: string; sarvamApiKey?: string };

export function rehearsalPlan(clinic: ClinicProfile, settings: Settings): Plan {
  const steps: Step[] = [];
  const add = (id: string, title: string, instruction: string) => steps.push({ id, title, instruction });
  add("setup", "Check the test setup", "Review all preflight warnings. Confirm the intended Meta app, clinic and number. Get consent from both testers and the assigned receptionist. Use fictional details only.");
  add("templates", "Check approved templates", "Verify the reminder, staff alert and daily summary templates and their languages. Check follow-up and review templates if enabled. Confirm the summary arrives on the assigned staff phone.");
  add("login", "Recover a staff sign-in", "Test sign-in recovery on a test account. If the login code template is pending, have an owner issue a fresh setup link and verify it works.");
  add("greeting", "Match the conversation", "Send a greeting from phone A. Verify the reply on the phone and the matching dashboard chat in this language.");
  add("facts", "Check hours and fees", "Ask for opening hours and fees. Compare both answers with the approved clinic profile.");
  add("booking", "Book a visit", "Book a fictional visit from phone A. Compare the doctor, day and time on the phone and dashboard.");
  add("move", "Move and confirm", "Move the visit to another time on the same day and confirm it. Check that only the new time remains booked.");
  add("cancel", "Cancel and check ownership", "Verify phone B cannot change A’s booking. Cancel from A. Check both phones and the dashboard for a released slot and no information sent to B.");
  add("competition", "Compete for one remaining place", "Have both testers request the last place at the same time. Check both phones and the calendar. Only one request should succeed.");
  add("reminder", "Receive a template reminder", "Leave the test conversation idle for over 24 hours. Verify the scheduled template arrives on the correct phone and its buttons work.");
  add("retry", "Recover a failed reminder", "In staging, simulate a temporary rejection. Check the retry and delivery. Exhaust retries on a second test and locate the failure under Needs attention.");
  add("handover", "Take over and hand back", "Ask for a person. Verify the staff alert on the assigned phone. Take over, reply, verify the bot pauses, then hand back and confirm it resumes.");
  add("urgent", "Check urgent routing", "Use the clinic-approved fictional urgent scenario during takeover and with AI unavailable. Verify the fixed notice and staff alert on the phones. Never call emergency services for a test.");
  add("outage", "Handle a provider outage", "In staging, interrupt delivery. Find the failed alert, reach the assigned staff member by an agreed alternate channel and resolve the issue. Restore delivery and verify a fresh alert.");
  add("restore", "Verify recovery and deletion", "Restore a backup in isolation. Compare the test clinic and visits, delete a fictional record, then verify deletions are reapplied after restoring an older backup. Keep all copies offline.");
  if (clinic.voiceNotes && settings.sarvamApiKey) add("voice", "Check voice notes", "Check the transcript and reply for a short voice note. Test a transcription failure and the staff fallback.");
  if (clinic.payments.depositRupees) add("deposit", "Check deposits in test mode", "Use a Razorpay test link only. Confirm one receipt on duplicate delivery, unpaid expiry and staff follow-up for a late payment.");
  if (clinic.followUps.rules.length) add("followup", "Check a follow-up", "Verify the expected follow-up template and both button actions on separate fictional visits.");
  if (clinic.reviews.link) add("review", "Check the review request", "Verify the correct link and recipient after attendance. Do not post a review.");
  return { languages: clinic.languages, steps };
}

interface Run {
  id: number; clinic_id: string; profile_revision: number; host: string; voice_enabled: number;
  checked_at: number; warnings: number; failures: number; plan: string;
}
interface Attempt {
  id: number; language: Lang; step: string; result: "pass" | "fail" | "blocked"; staff_id: number; recorded_at: number;
}

export function profileRevision(db: Db, clinicId: string) {
  const row = db.prepare("SELECT updated_at FROM clinics WHERE id = ? AND active = 1").get(clinicId) as { updated_at: number } | undefined;
  return row?.updated_at;
}

function host(settings: Settings) {
  return URL.canParse(settings.publicBaseUrl) ? new URL(settings.publicBaseUrl).origin : "";
}

// Only the installed-clinic CLI writes preflight evidence. Never save provider responses,
// phone numbers, credentials or the clinic profile in the rehearsal log.
export function savePreflight(db: Db, clinic: ClinicProfile, revision: number, settings: Settings, results: CheckResult[], now: number) {
  return db.transaction(() => {
    if (profileRevision(db, clinic.id) !== revision) throw new Error("Clinic changed during preflight. Run it again.");
    if (!results.length) throw new Error("Missing preflight results.");
    const count = (level: string) => results.filter(r => r.level === level).length;
    const row = db.prepare(`INSERT INTO rehearsal_runs
      (clinic_id, profile_revision, host, voice_enabled, checked_at, warnings, failures, plan) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(clinic.id, revision, host(settings), Number(!!settings.sarvamApiKey), now, count("warn"), count("fail"),
        JSON.stringify(rehearsalPlan(clinic, settings)));
    return Number(row.lastInsertRowid);
  }).immediate();
}

export function rehearsalStatus(db: Db, clinic: ClinicProfile, settings: Settings) {
  const run = db.prepare("SELECT * FROM rehearsal_runs WHERE clinic_id = ? ORDER BY id DESC LIMIT 1").get(clinic.id) as Run | undefined;
  if (!run) return;
  const plan: Plan = JSON.parse(run.plan);
  const stale = run.profile_revision !== profileRevision(db, clinic.id) || run.host !== host(settings) ||
    run.voice_enabled !== Number(!!settings.sarvamApiKey) || run.plan !== JSON.stringify(rehearsalPlan(clinic, settings));
  const attempts = db.prepare("SELECT * FROM rehearsal_attempts WHERE run_id = ? ORDER BY id").all(run.id) as Attempt[];
  const latest = new Map(attempts.map(a => [a.language + "/" + a.step, a]));
  const get = (language: Lang, step: string) => latest.get(language + "/" + step);
  const passed = [...latest.values()].filter(a => a.result === "pass").length;
  const total = plan.languages.length * plan.steps.length;
  const eligible = !stale && run.failures === 0;
  return { run, plan, stale, attempts, get, passed, total, eligible, complete: eligible && passed === total };
}

const submission = z.object({
  run: z.string().regex(/^[1-9]\d*$/), previous: z.string().regex(/^\d+$/), language: z.string(), step: z.string(),
  result: z.enum(["pass", "fail", "blocked"]),
});

export function recordAttempt(db: Db, clinic: ClinicProfile, user: StaffUser, settings: Settings, input: unknown, now: number) {
  const parsed = submission.safeParse(input);
  if (!parsed.success || user.clinic_id !== clinic.id || !user.active) return 400;
  const { run, previous, language, step, result } = parsed.data;
  return db.transaction(() => {
    const status = rehearsalStatus(db, clinic, settings);
    if (!status?.eligible || String(status.run.id) !== run) return 409;
    const lang = status.plan.languages.find(l => l === language);
    if (!lang || !status.plan.steps.some(s => s.id === step)) return 400;
    if (step !== "setup" && status.get(lang, "setup")?.result !== "pass") return 409;
    // A stale phone tab must not overwrite a newer failure or retest.
    if (String(status.get(lang, step)?.id ?? 0) !== previous) return 409;
    db.prepare(`INSERT INTO rehearsal_attempts (run_id, language, step, result, staff_id, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(status.run.id, lang, step, result, user.id, now);
    // A failed retest during a pilot requires an explicit owner resume, even after a later pass.
    if (result !== "pass") {
      db.prepare("UPDATE pilots SET state = 'paused', revision = revision + 1 WHERE clinic_id = ? AND state = 'active'")
        .run(clinic.id);
    }
    logActivity(db, clinic.id, user.id, "Recorded phone rehearsal", `#${run} · ${lang} · ${step} · ${result}`, now);
    return 303;
  }).immediate();
}

// The owner can reconcile tester IDs against the staff roster without exporting
// names, patient chats, phone numbers, dashboard keys or provider error details.
export function rehearsalReport(db: Db, clinic: ClinicProfile, settings: Settings) {
  return db.transaction(() => {
    const current = rehearsalStatus(db, clinic, settings);
    const runs = db.prepare(`SELECT id, checked_at, warnings, failures, plan FROM rehearsal_runs
      WHERE clinic_id = ? ORDER BY id`).all(clinic.id) as Pick<Run, "id" | "checked_at" | "warnings" | "failures" | "plan">[];
    const attempts = db.prepare(`SELECT a.run_id, a.id, a.language, a.step, a.result, a.staff_id, a.recorded_at
      FROM rehearsal_attempts a JOIN rehearsal_runs r ON r.id = a.run_id
      WHERE r.clinic_id = ? ORDER BY a.id`).all(clinic.id);
    return {
      clinic: clinic.id, timestamps: "Unix milliseconds", current_run: current?.run.id ?? null,
      stale: current?.stale ?? false, passed: current?.passed ?? 0, required: current?.total ?? 0,
      rehearsal_complete: current?.complete ?? false,
      runs: runs.map(r => ({ ...r, plan: JSON.parse(r.plan) })), attempts,
    };
  })();
}
