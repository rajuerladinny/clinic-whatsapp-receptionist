import type { StaffUser } from "./auth.js";
import type { ClinicProfile } from "./clinic.js";
import { config } from "./config.js";
import { inr, isOperator } from "./costs.js";
import type { Db } from "./db.js";
import { INCIDENTS, incidents, pilotDays, pilotMode, pilotScore } from "./pilot.js";
import { rehearsalStatus } from "./rehearsal.js";
import { localParts } from "./time.js";
import { esc } from "./views.js";

export function pilotView(db: Db, clinic: ClinicProfile, user: StaffUser, csrf: string, now: number, selection: unknown) {
  const { pilot: p, manual } = pilotMode(db, clinic, now);
  const base = `/dashboard/${clinic.id}/pilot`;
  const owner = user.role === "owner";
  const rehearsal = rehearsalStatus(db, clinic, config);
  const form = (action: string, label: string, extra = "", danger = false) => `
    <form method="post" action="${base}">
      <input type="hidden" name="csrf" value="${esc(csrf)}">
      <input type="hidden" name="revision" value="${p?.revision ?? 0}">
      <input type="hidden" name="action" value="${action}">
      <input type="hidden" name="run" value="${rehearsal?.run.id ?? 0}">
      ${extra}<div class="actions"><button class="btn ${danger ? "danger" : "primary"}">${label}</button></div>
    </form>`;
  const approval = '<label><input type="checkbox" name="approved" value="yes" required> I confirm clinic lead approval.</label>';
  const scope = `<p>One clinic for 14 local calendar days, including the start date. FAQs, bookings, appointment changes, reminders and handovers only.</p>
    <p class="small">Staff handling keeps chats and staff replies open. Emergency notices and handover alerts continue. A pause cannot recall messages already sent.</p>`;
  const prerequisite = `<p class="alert note">Complete the <a href="/dashboard/${clinic.id}/rehearsal">phone rehearsal</a> for the current settings first.</p>`;
  if (!p) {
    const occupied = db.prepare("SELECT 1 FROM pilots WHERE state != 'signed'").get();
    const holds = db.prepare("SELECT 1 FROM payments WHERE clinic_id = ? AND status IN ('new','awaiting')").get(clinic.id);
    const start = !owner ? "<p>Only a clinic owner can start a pilot.</p>"
      : occupied ? "<p>Another supervised pilot is still open.</p>"
      : holds ? "<p>Settle pending deposit holds before starting.</p>"
      : !rehearsal?.complete || config.demoMode || config.standby ? prerequisite
      : form("start", "Start supervised pilot", `<h2>Previous 14 days of manual work</h2>
        <p class="small">Optional totals for comparison. Leave unknown values blank.</p>
        <label for="bookings">Bookings excluding cancellations</label><input id="bookings" name="bookings" type="number" min="0" max="9999999">
        <label for="missed">No-shows</label><input id="missed" name="missed" type="number" min="0" max="9999999">${approval}`);
    return `<section class="card"><h1>Supervised pilot</h1>${scope}${start}</section>`;
  }

  const days = pilotDays(p);
  const today = localParts(now, p.timezone).date;
  const elapsed = days.filter(d => d <= today);
  const day = elapsed.find(d => d === selection) ?? elapsed.at(-1) ?? days[0];
  const reviews = db.prepare("SELECT day, staff_id, reviewed_at FROM pilot_reviews WHERE clinic_id = ?").all(clinic.id) as
    { day: string; staff_id: number; reviewed_at: number }[];
  const review = reviews.find(r => r.day === day);
  const signed = p.state === "signed";
  const expired = now >= p.ends_at;
  const issues = incidents(db, clinic.id);
  const open = issues.filter(i => i.closed_at === null);
  const urgent = db.prepare("SELECT 1 FROM handovers WHERE clinic_id = ? AND kind = 'urgent' AND status = 'open'").get(clinic.id);
  const time = (at: number) => esc(new Date(at).toLocaleString("en-IN", { timeZone: p.timezone, dateStyle: "medium", timeStyle: "short" }));
  const dates = elapsed.map(d => `<a href="${base}?day=${d}" class="chip${d === day ? " on" : ""}">${d.slice(5)}${reviews.some(r => r.day === d) ? " ✓" : ""}</a>`).join("");
  const daily = pilotScore(db, p, now, day);
  const total = pilotScore(db, p, now);
  const minutes = (n: number | null) => n === null ? "—" : n.toFixed(1) + " min";
  const money = (n: number | null) => n === null ? "—" : inr(n);
  const row = (name: string, daily: number | string, total: number | string) =>
    `<tr><th scope="row" style="text-align:left;padding:6px 0">${name}</th><td>${daily}</td><td>${total}</td></tr>`;
  const report = `<section class="card"><h2>Daily review · ${day}</h2>
    <nav class="chips" aria-label="Pilot days">${dates}</nav>
    <table style="width:100%;text-align:right;font-size:14px;margin:12px 0"><thead><tr><th></th><th>Day</th><th>Pilot</th></tr></thead><tbody>
      ${row("Bookings", daily.visits, total.visits)}
      ${row("Failed changes", daily.changes, total.changes)}
      ${row("Duplicate reports", daily.duplicates, total.duplicates)}
      ${row("No-shows", daily.noShows, total.noShows)}
      ${row("Reminders due", daily.due, total.due)}
      ${row("Accepted", daily.accepted, total.accepted)}
      ${row("Delivered", daily.delivered, total.delivered)}
      ${row("Handovers", daily.alerts, total.alerts)}
      ${row("Still open", daily.unresolved, total.unresolved)}
      ${row("Mean staff reply", minutes(daily.response), minutes(total.response))}
      ${isOperator(user.phone) ? row("Est. cost per booking", money(daily.perBooking), money(total.perBooking)) : ""}
    </tbody></table>
    <p class="small">Previous 14 days · Bookings ${p.baseline_bookings ?? "—"} · No-shows ${p.baseline_no_shows ?? "—"}</p>
    <p class="muted small">Cancelled bookings excluded. Delivery requires a delivered or read receipt. Reply time uses first recorded staff replies. A dash means unavailable.</p>
    ${review ? `<p class="alert ok">Reviewed by staff #${review.staff_id} · ${time(review.reviewed_at)}</p>` : ""}
    ${signed ? "" : form("review", review ? "Update review" : "Mark day reviewed", `<input type="hidden" name="day" value="${day}">`)}
  </section>`;
  const incident = form("incident", "Report and pause", `<label for="kind">Critical incident</label>
    <select id="kind" name="kind" required><option value="">Choose an incident</option>${Object.entries(INCIDENTS)
      .map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>`, true);
  const history = issues.map(i => `<div class="hand"><div><b>#${i.id} · ${INCIDENTS[i.kind]}</b><div class="meta">${time(i.opened_at)}</div>
    ${i.closed_at !== null ? "Closed · " + time(i.closed_at) : owner ? form("close", "Confirm resolved",
      `<input type="hidden" name="issue" value="${i.id}">`) : "Open"}</div></div>`).join("");
  const controls = signed ? `Signed off by staff #${p.signed_by} · ${time(p.signed_at!)}. Staff handling remains on.`
    : open.length ? "Resolve all critical incidents before resuming or signing off."
    : !owner ? "Only an owner can resume or sign off."
    : !rehearsal?.complete ? prerequisite
    : expired ? reviews.length !== 14 || urgent ? "Review all 14 days and resolve urgent alerts to sign off."
      : form("sign", "Sign off and keep staff handling", approval)
    : !manual ? "Automation is active." : form("resume", "Resume supervised pilot");
  return `<section class="card"><h1>Supervised pilot · ${signed ? "Signed off" : expired ? "Ended" : manual ? "Paused" : "Active"}</h1>
    <p class="meta">${days[0]} – ${days[13]} · ${esc(p.timezone)} · ${reviews.length}/14 days reviewed</p>
    ${scope}${signed ? "" : incident}<div class="actions">${controls}</div></section>
    ${history ? `<section class="card"><h2>Incident history</h2>${history}</section>` : ""}${report}`;
}
