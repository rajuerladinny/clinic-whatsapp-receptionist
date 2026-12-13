import crypto from "node:crypto";
import express, { type Request, type Response, type NextFunction } from "express";
import type { ClinicProfile } from "./clinic.js";
import {
  type AppointmentStatus, addMessage, appointmentsOn, clinicById, getAppointment, getPatient, openHandovers,
  recentChats, recentMessages, resolveHandovers, setAppointmentStatus, setPausedUntil,
} from "./db.js";
import type { AppCtx } from "./handler.js";
import { addDays, friendly, localParts } from "./time.js";

const HOUR = 60 * 60 * 1000;
const FAR_FUTURE = 8_000_000_000_000;

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function safeEqual(a: string, b: string): boolean {
  const x = crypto.createHash("sha256").update(a).digest();
  const y = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(x, y);
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;margin:0;background:#f4f6f5;color:#1d2b24}
header{background:#0b6e4f;color:#fff;padding:12px 16px}header a{color:#fff}
main{max-width:760px;margin:0 auto;padding:12px}
section{background:#fff;border-radius:10px;padding:12px 14px;margin:12px 0;box-shadow:0 1px 2px #0001}
h1{font-size:18px;margin:0}h2{font-size:16px;margin:0 0 8px}
table{width:100%;border-collapse:collapse}td{padding:6px 4px;border-top:1px solid #eee;vertical-align:top;font-size:14px}
.btn{display:inline-block;border:1px solid #0b6e4f;background:#fff;color:#0b6e4f;border-radius:6px;padding:4px 8px;font-size:13px;cursor:pointer;text-decoration:none}
.btn.main{background:#0b6e4f;color:#fff}.muted{color:#667}.tag{font-size:12px;padding:2px 6px;border-radius:4px;background:#eef}
.urgent{background:#fde2e1;color:#9b1c1c}.msg{margin:6px 0;padding:8px 10px;border-radius:8px;max-width:85%;white-space:pre-wrap;font-size:14px}
.patient{background:#fff;border:1px solid #ddd}.bot{background:#dcf8c6;margin-left:auto}.staff{background:#cfe8ff;margin-left:auto}
.system{background:#eee;font-size:12px}form.inline{display:inline}textarea{width:100%;box-sizing:border-box;font:inherit;padding:8px}
</style></head><body>${body}</body></html>`;
}

function statusTag(s: AppointmentStatus): string {
  const label = { booked: "Booked", confirmed: "Confirmed ✅", cancelled: "Cancelled", attended: "Came", no_show: "No-show" }[s];
  return `<span class="tag">${label}</span>`;
}

export function dashboardRouter(ctx: AppCtx): express.Router {
  const r = express.Router({ mergeParams: true });
  r.use(express.urlencoded({ extended: false }));

  // Every dashboard request must carry the clinic's secret key (?k= or form field k).
  r.use("/:clinicId", (req: Request, res: Response, next: NextFunction) => {
    const clinic = clinicById(ctx.db, String(req.params.clinicId));
    const key = String((req.query.k ?? req.body?.k ?? "") as string);
    if (!clinic || !safeEqual(key, clinic.dashboardKey)) {
      res.status(403).send(page("Not allowed", "<main><section>Wrong or missing link. Ask for a new dashboard link.</section></main>"));
      return;
    }
    res.locals.clinic = clinic;
    next();
  });

  r.get("/:clinicId", (req, res) => {
    const clinic: ClinicProfile = res.locals.clinic;
    const now = ctx.now?.() ?? Date.now();
    const today = localParts(now, clinic.timezone).date;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date)) ? String(req.query.date) : today;
    const k = encodeURIComponent(clinic.dashboardKey);
    const link = (path: string) => `/dashboard/${clinic.id}${path}${path.includes("?") ? "&" : "?"}k=${k}`;

    const appts = appointmentsOn(ctx.db, clinic.id, date);
    const apptRows = appts.map((a) => `<tr>
      <td><b>${esc(friendly(a.date, a.time).split(", ").at(-1))}</b></td>
      <td>${esc(a.patient_name)}<br><a class="muted" href="${link(`/chat/${a.wa_id}`)}">+${esc(a.wa_id)}</a>${a.reason ? `<br><span class="muted">${esc(a.reason)}</span>` : ""}</td>
      <td>${statusTag(a.status)}<br>${(["attended", "no_show", "cancelled"] as const)
        .filter((s) => s !== a.status)
        .map((s) => `<form class="inline" method="post" action="/dashboard/${clinic.id}/appointments/${a.id}/status">
          <input type="hidden" name="k" value="${esc(clinic.dashboardKey)}"><input type="hidden" name="status" value="${s}">
          <input type="hidden" name="date" value="${date}">
          <button class="btn">${{ attended: "Came", no_show: "No-show", cancelled: "Cancel" }[s]}</button></form>`).join(" ")}</td></tr>`).join("");

    const handovers = openHandovers(ctx.db, clinic.id).slice(0, 20).map((h) => `<tr>
      <td><span class="tag ${h.kind === "urgent" ? "urgent" : ""}">${esc(h.kind)}</span></td>
      <td>${esc(h.reason)}<br><a href="${link(`/chat/${h.wa_id}`)}">Open chat +${esc(h.wa_id)}</a></td></tr>`).join("");

    const chats = recentChats(ctx.db, clinic.id, 25).map((c) => `<tr>
      <td><a href="${link(`/chat/${c.wa_id}`)}">${esc(c.name || "+" + c.wa_id)}</a>${c.paused_until > now ? ' <span class="tag">Staff</span>' : ""}</td>
      <td class="muted">${esc(c.last_body.slice(0, 80))}</td></tr>`).join("");

    res.send(page(`${clinic.name} dashboard`, `<header><h1>${esc(clinic.name)}</h1></header><main>
      <section><h2>Appointments: ${esc(friendly(date, "00:00").split(",")[0])} ${date === today ? "(today)" : ""}</h2>
        <p><a class="btn" href="${link(`?date=${addDays(date, -1)}`)}">◀ Prev</a>
        <a class="btn" href="${link(`?date=${today}`)}">Today</a>
        <a class="btn" href="${link(`?date=${addDays(date, 1)}`)}">Next ▶</a></p>
        ${apptRows ? `<table>${apptRows}</table>` : '<p class="muted">No appointments.</p>'}</section>
      <section><h2>Needs attention (${openHandovers(ctx.db, clinic.id).length})</h2>
        ${handovers ? `<table>${handovers}</table>` : '<p class="muted">Nothing pending. 🎉</p>'}</section>
      <section><h2>Recent chats</h2>${chats ? `<table>${chats}</table>` : '<p class="muted">No chats yet.</p>'}</section>
    </main>`));
  });

  r.post("/:clinicId/appointments/:id/status", (req, res) => {
    const clinic: ClinicProfile = res.locals.clinic;
    const appt = getAppointment(ctx.db, Number(req.params.id));
    const status = String(req.body.status) as AppointmentStatus;
    if (appt && appt.clinic_id === clinic.id && ["attended", "no_show", "cancelled", "confirmed", "booked"].includes(status)) {
      setAppointmentStatus(ctx.db, appt.id, status);
    }
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body.date)) ? `&date=${req.body.date}` : "";
    res.redirect(303, `/dashboard/${clinic.id}?k=${encodeURIComponent(clinic.dashboardKey)}${date}`);
  });

  r.get("/:clinicId/chat/:waId", (req, res) => {
    const clinic: ClinicProfile = res.locals.clinic;
    const waId = String(req.params.waId);
    const patient = getPatient(ctx.db, clinic.id, waId);
    if (!patient) return void res.status(404).send(page("Not found", "<main><section>No such chat.</section></main>"));
    const now = ctx.now?.() ?? Date.now();
    const paused = patient.paused_until > now;
    const windowOpen = now - patient.last_inbound_at < 24 * HOUR;
    const k = esc(clinic.dashboardKey);
    const msgs = recentMessages(ctx.db, clinic.id, waId, 100).map((m) =>
      `<div class="msg ${m.sender}"><span class="muted">${m.sender === "bot" ? "Bot" : m.sender === "staff" ? "Staff" : m.sender === "patient" ? "Patient" : ""} · ${esc(new Date(m.created_at).toLocaleString("en-IN", { timeZone: clinic.timezone, hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" }))}</span><br>${esc(m.body)}</div>`).join("");
    const action = (path: string, label: string, cls = "btn") =>
      `<form class="inline" method="post" action="/dashboard/${clinic.id}/chat/${waId}/${path}"><input type="hidden" name="k" value="${k}"><button class="${cls}">${label}</button></form>`;
    res.send(page(`Chat with ${patient.name ?? waId}`, `<header><a href="/dashboard/${clinic.id}?k=${encodeURIComponent(clinic.dashboardKey)}">◀ Back</a>
      <h1>${esc(patient.name || "Patient")} · +${esc(waId)}</h1></header><main>
      <section>${paused ? "🧑‍⚕️ Staff are handling this chat. The bot is quiet." : "🤖 The bot is answering this chat."}
        <p>${paused ? action("release", "Hand back to bot", "btn main") : action("takeover", "Take over chat", "btn main")}
        ${action("resolve", "Mark issues done")}</p></section>
      <section>${msgs || '<p class="muted">No messages.</p>'}</section>
      <section><h2>Reply as clinic</h2>
        ${windowOpen ? `<form method="post" action="/dashboard/${clinic.id}/chat/${waId}/reply"><input type="hidden" name="k" value="${k}">
          <textarea name="text" rows="3" required maxlength="2000"></textarea><p><button class="btn main">Send on WhatsApp</button></p></form>`
          : '<p class="muted">The patient last wrote more than 24 hours ago, so WhatsApp only allows approved templates. Please call them instead.</p>'}
      </section></main>`));
  });

  const back = (res: Response, clinic: ClinicProfile, waId: string) =>
    res.redirect(303, `/dashboard/${clinic.id}/chat/${waId}?k=${encodeURIComponent(clinic.dashboardKey)}`);

  r.post("/:clinicId/chat/:waId/takeover", (req, res) => {
    const clinic: ClinicProfile = res.locals.clinic;
    setPausedUntil(ctx.db, clinic.id, String(req.params.waId), FAR_FUTURE);
    back(res, clinic, String(req.params.waId));
  });

  r.post("/:clinicId/chat/:waId/release", (req, res) => {
    const clinic: ClinicProfile = res.locals.clinic;
    setPausedUntil(ctx.db, clinic.id, String(req.params.waId), 0);
    resolveHandovers(ctx.db, clinic.id, String(req.params.waId));
    back(res, clinic, String(req.params.waId));
  });

  r.post("/:clinicId/chat/:waId/resolve", (req, res) => {
    const clinic: ClinicProfile = res.locals.clinic;
    resolveHandovers(ctx.db, clinic.id, String(req.params.waId));
    back(res, clinic, String(req.params.waId));
  });

  r.post("/:clinicId/chat/:waId/reply", async (req, res) => {
    const clinic: ClinicProfile = res.locals.clinic;
    const waId = String(req.params.waId);
    const text = String(req.body.text ?? "").trim().slice(0, 2000);
    const patient = getPatient(ctx.db, clinic.id, waId);
    const now = ctx.now?.() ?? Date.now();
    if (patient && text && now - patient.last_inbound_at < 24 * HOUR) {
      try {
        await ctx.sender.sendText(clinic, waId, text);
        addMessage(ctx.db, clinic.id, waId, "staff", text, now);
        if (patient.paused_until < now + clinic.botPauseHours * HOUR) {
          setPausedUntil(ctx.db, clinic.id, waId, now + clinic.botPauseHours * HOUR);
        }
      } catch (err) {
        ctx.log?.("Staff reply failed", err);
        addMessage(ctx.db, clinic.id, waId, "system", `Sending failed: ${(err as Error).message.slice(0, 200)}`, now);
      }
    }
    back(res, clinic, waId);
  });

  return r;
}
