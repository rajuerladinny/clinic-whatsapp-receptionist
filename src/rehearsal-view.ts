import type { StaffUser } from "./auth.js";
import type { ClinicProfile } from "./clinic.js";
import { config } from "./config.js";
import type { Db } from "./db.js";
import { LANGUAGES } from "./i18n.js";
import { rehearsalPlan, rehearsalStatus } from "./rehearsal.js";
import { esc } from "./views.js";

export function rehearsalView(db: Db, clinic: ClinicProfile, user: StaffUser, csrf: string, language: unknown) {
  const status = rehearsalStatus(db, clinic, config);
  const plan = status?.plan ?? rehearsalPlan(clinic, config);
  const lang = plan.languages.find(l => l === language) ?? plan.languages[0];
  const base = `/dashboard/${clinic.id}/rehearsal`;
  const time = (ms: number) => esc(new Date(ms).toLocaleString("en-IN", {
    timeZone: clinic.timezone, dateStyle: "medium", timeStyle: "short",
  }));
  const names = new Map((db.prepare("SELECT id, name FROM staff_users WHERE clinic_id = ?")
    .all(clinic.id) as { id: number; name: string }[]).map(s => [s.id, s.name]));
  const header = status ? `<div class="meta">Run #${status.run.id} · ${time(status.run.checked_at)} · ${esc(clinic.timezone)}</div>
    <p>Preflight · Failures ${status.run.failures} · Warnings ${status.run.warnings}</p>` : "";
  const blocked = !status ? "Preview only. Ask the operator to run preflight on the installed clinic."
    : status.stale ? "Settings changed. Start a new rehearsal before recording more results."
    : status.run.failures ? "Preflight failed. Resolve the failures and run the checks again." : "";
  const summary = blocked
    ? `<div class="alert note">${blocked}<p style="overflow-wrap:anywhere"><code>npm run preflight -- ${esc(clinic.id)} --rehearsal</code></p></div>`
    : `<div class="alert ${status!.complete ? "ok" : "note"}"><strong>${status!.passed} of ${status!.total} passed</strong> across all languages.
      ${status!.complete ? "All checks recorded. Awaiting clinic review." : "Retest any failed or blocked steps."}</div>`;
  const languages = plan.languages.map(l => {
    const passed = plan.steps.filter(s => status?.get(l, s.id)?.result === "pass").length;
    return `<a class="chip${l === lang ? " on" : ""}" href="${base}?language=${l}" ${l === lang ? 'aria-current="page"' : ""}>
      ${LANGUAGES[l]} <span>${passed}/${plan.steps.length}</span></a>`;
  }).join("");
  const setupDone = status?.get(lang, "setup")?.result === "pass";
  const steps = plan.steps.map((step, i) => {
    const latest = status?.get(lang, step.id);
    const attempts = status?.attempts.filter(a => a.language === lang && a.step === step.id) ?? [];
    const history = attempts.map(a => `<li>${a.result} · ${esc(names.get(a.staff_id) ?? "Staff")} (#${a.staff_id}) · ${time(a.recorded_at)}</li>`).join("");
    const badge = !latest ? '<span class="pill">Pending</span>' : latest.result === "pass" ? '<span class="pill s-confirmed">Passed</span>'
      : `<span class="pill k-urgent">${latest.result === "fail" ? "Failed" : "Blocked"}</span>`;
    const buttons = !blocked && (setupDone || step.id === "setup") ? `
      <form method="post" action="${base}" class="actions" aria-label="${esc(step.title)}">
        <input type="hidden" name="csrf" value="${esc(csrf)}">
        <input type="hidden" name="run" value="${status!.run.id}">
        <input type="hidden" name="language" value="${lang}">
        <input type="hidden" name="step" value="${step.id}">
        <input type="hidden" name="previous" value="${latest?.id ?? 0}">
        <button name="result" value="pass" class="btn ok">Pass</button>
        <button name="result" value="fail" class="btn danger">Fail</button>
        <button name="result" value="blocked" class="btn warn">Blocked</button>
      </form>` : "";
    return `<section class="card" id="${step.id}" style="scroll-margin-top:145px">
      <div class="card-head"><h2>${i + 1}. ${esc(step.title)}</h2>${badge}</div>
      <p>${esc(step.instruction)}</p>
      ${latest ? `<details class="muted small"><summary>${esc(names.get(latest.staff_id) ?? "Staff")} · ${time(latest.recorded_at)} · Attempts ${attempts.length}</summary><ul>${history}</ul></details>` : ""}
      ${buttons}</section>`;
  }).join("");
  return `<section class="card"><h1>Phone rehearsal</h1>${header}${summary}
    <p class="small">Use consenting testers and fictional details. Record what you observed on the devices. These buttons only save results and never send a message or change a booking.</p>
    ${status && user.role === "owner" ? `<a class="btn sm" href="${base}/report">Download history (JSON)</a>` : ""}
    <nav aria-label="Rehearsal language" class="chips">${languages}</nav>
    ${!blocked && !setupDone ? '<p class="small">Pass the setup check to unlock this language.</p>' : ""}</section>${steps}`;
}
