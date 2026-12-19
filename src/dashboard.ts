import express, { type Request, type Response, type NextFunction } from "express";
import {
  LoginLimiter, type Role, SESSION_MS, type StaffUser, addStaff, checkLogin, clinicUsesLogins, endSession, getStaff,
  issueSetupLink, listStaff, logActivity, normalizePhone, passwordProblem, recentActivity, removeStaff, safeEqual,
  sessionUser, setPassword, staffBySetupToken, startSession,
} from "./auth.js";
import type { ClinicProfile } from "./clinic.js";
import { config } from "./config.js";
import {
  type AppointmentStatus, addMessage, appointmentsOn, clinicById, getAppointment, getPatient, openHandovers,
  recentChats, recentMessages, resolveHandovers, setAppointmentStatus, setPausedUntil,
} from "./db.js";
import type { AppCtx } from "./handler.js";
import { addDays, friendly, localParts } from "./time.js";

const HOUR = 60 * 60 * 1000;
const FAR_FUTURE = 8_000_000_000_000;
const COOKIE = "staff_session";

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;margin:0;background:#f4f6f5;color:#1d2b24}
header{background:#0b6e4f;color:#fff;padding:12px 16px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between}
header a,header button.link{color:#fff}
main{max-width:760px;margin:0 auto;padding:12px}
section{background:#fff;border-radius:10px;padding:12px 14px;margin:12px 0;box-shadow:0 1px 2px #0001}
h1{font-size:18px;margin:0}h2{font-size:16px;margin:0 0 8px}
table{width:100%;border-collapse:collapse}td{padding:6px 4px;border-top:1px solid #eee;vertical-align:top;font-size:14px}
.btn{display:inline-block;border:1px solid #0b6e4f;background:#fff;color:#0b6e4f;border-radius:6px;padding:4px 8px;font-size:13px;cursor:pointer;text-decoration:none}
.btn.main{background:#0b6e4f;color:#fff}.muted{color:#667}.tag{font-size:12px;padding:2px 6px;border-radius:4px;background:#eef}
.urgent{background:#fde2e1;color:#9b1c1c}.msg{margin:6px 0;padding:8px 10px;border-radius:8px;max-width:85%;white-space:pre-wrap;font-size:14px}
.patient{background:#fff;border:1px solid #ddd}.bot{background:#dcf8c6;margin-left:auto}.staff{background:#cfe8ff;margin-left:auto}
.system{background:#eee;font-size:12px}form.inline{display:inline}textarea{width:100%;box-sizing:border-box;font:inherit;padding:8px}
label{display:block;margin:10px 0 4px;font-size:14px}input[type=text],input[type=tel],input[type=password],select{width:100%;box-sizing:border-box;font:inherit;padding:10px;border:1px solid #ccc;border-radius:6px}
.error{background:#fde2e1;color:#9b1c1c;padding:8px 10px;border-radius:6px}.note{background:#fff7d6;padding:8px 10px;border-radius:6px}
.who{font-size:14px;opacity:.9}button.link{background:none;border:0;padding:0;font:inherit;text-decoration:underline;cursor:pointer}
.copy{word-break:break-all;font-family:ui-monospace,monospace;font-size:13px;background:#f4f6f5;padding:8px;border-radius:6px}
</style></head><body>${body}</body></html>`;
}

function statusTag(s: AppointmentStatus): string {
  const label = { booked: "Booked", confirmed: "Confirmed ✅", cancelled: "Cancelled", attended: "Came", no_show: "No-show" }[s];
  return `<span class="tag">${label}</span>`;
}

/** Who is using the dashboard: a signed-in person, or (until the clinic sets up logins) the shared link. */
interface Auth { user: StaffUser | null; csrf: string; key: string | null }

/** Builds links and hidden form fields that carry the right credential for this request. */
function navFor(clinic: ClinicProfile, auth: Auth) {
  const base = `/dashboard/${clinic.id}`;
  return {
    base,
    link: (path = "") => auth.key ? `${base}${path}${path.includes("?") ? "&" : "?"}k=${encodeURIComponent(auth.key)}` : `${base}${path}`,
    hidden: () => auth.key
      ? `<input type="hidden" name="k" value="${esc(auth.key)}">`
      : `<input type="hidden" name="csrf" value="${esc(auth.csrf)}">`,
    post: (path: string, label: string, cls = "btn", extra = "") =>
      `<form class="inline" method="post" action="${base}${path}">${auth.key ? `<input type="hidden" name="k" value="${esc(auth.key)}">` : `<input type="hidden" name="csrf" value="${esc(auth.csrf)}">`}${extra}<button class="${cls}">${label}</button></form>`,
  };
}

function readCookie(req: Request, name: string): string {
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return "";
}

/** Only ever send people back to a page of this clinic's dashboard, never to another site. */
function safeNext(clinic: ClinicProfile, next: unknown): string {
  const base = `/dashboard/${clinic.id}`;
  const n = String(next ?? "");
  return n === base || n.startsWith(`${base}/`) || n.startsWith(`${base}?`) ? n : base;
}

const actionLabel: Record<string, string> = { attended: "Came", no_show: "No-show", cancelled: "Cancel" };

export function dashboardRouter(ctx: AppCtx, opts: { secureCookies?: boolean } = {}): express.Router {
  const r = express.Router({ mergeParams: true });
  const secure = opts.secureCookies ?? config.publicBaseUrl.startsWith("https://");
  const limiter = new LoginLimiter();
  const now = () => ctx.now?.() ?? Date.now();
  r.use(express.urlencoded({ extended: false, limit: "20kb" }));

  const setCookie = (res: Response, clinic: ClinicProfile, value: string, maxAgeMs: number) => {
    res.append("Set-Cookie", `${COOKIE}=${encodeURIComponent(value)}; Path=/dashboard/${clinic.id}; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure ? "; Secure" : ""}`);
  };
  const signIn = (res: Response, clinic: ClinicProfile, user: StaffUser) => {
    const { token } = startSession(ctx.db, user, now());
    setCookie(res, clinic, token, SESSION_MS);
  };
  const clinicOf = (res: Response): ClinicProfile => res.locals.clinic;
  const authOf = (res: Response): Auth => res.locals.auth;
  const log = (res: Response, action: string, detail = "") =>
    logActivity(ctx.db, clinicOf(res).id, authOf(res).user?.id ?? null, action, detail, now());

  // Every page needs a signed-in person; the shared link still works for clinics without logins.
  r.use("/:clinicId", (req: Request, res: Response, next: NextFunction) => {
    const clinic = clinicById(ctx.db, String(req.params.clinicId));
    if (!clinic) return void res.status(404).send(page("Not found", "<main><section>Unknown clinic.</section></main>"));
    res.locals.clinic = clinic;
    if (req.path === "/login" || req.path.startsWith("/setup/")) return next();

    const session = sessionUser(ctx.db, clinic.id, readCookie(req, COOKIE), now());
    if (session) {
      if (req.method === "POST" && !safeEqual(String(req.body?.csrf ?? ""), session.csrf)) {
        return void res.status(403).send(page("Expired", `<main><section>This page has expired. <a href="/dashboard/${clinic.id}">Open the dashboard again</a> and retry.</section></main>`));
      }
      res.locals.auth = { user: session.user, csrf: session.csrf, key: null } satisfies Auth;
      return next();
    }

    const key = String(req.query.k ?? req.body?.k ?? "");
    const keyOk = key !== "" && safeEqual(key, clinic.dashboardKey);
    if (keyOk && !clinicUsesLogins(ctx.db, clinic.id)) {
      res.locals.auth = { user: null, csrf: "", key } satisfies Auth;
      return next();
    }
    if (req.method !== "GET") return void res.status(403).send(page("Not allowed", "<main><section>Please sign in again.</section></main>"));
    const url = new URL(req.originalUrl, "http://x");
    url.searchParams.delete("k");
    const back = encodeURIComponent(url.pathname + url.search);
    res.redirect(303, `/dashboard/${clinic.id}/login?next=${back}${keyOk ? "&old=1" : ""}`);
  });

  // ---------- sign in, set password, sign out ----------

  const loginPage = (clinic: ClinicProfile, opts: { next: string; error?: string; note?: string; phone?: string }) =>
    page(`Sign in · ${clinic.name}`, `<header><h1>${esc(clinic.name)}</h1></header><main><section>
      <h2>Staff sign-in</h2>
      ${opts.note ? `<p class="note">${esc(opts.note)}</p>` : ""}${opts.error ? `<p class="error">${esc(opts.error)}</p>` : ""}
      <form method="post" action="/dashboard/${clinic.id}/login">
        <input type="hidden" name="next" value="${esc(opts.next)}">
        <label for="phone">Mobile number</label>
        <input type="tel" id="phone" name="phone" autocomplete="username" required value="${esc(opts.phone ?? "")}" placeholder="98000 11111">
        <label for="password">Password</label>
        <input type="password" id="password" name="password" autocomplete="current-password" required>
        <p><button class="btn main">Sign in</button></p>
      </form>
      <p class="muted">Forgot your password? Ask the clinic owner for a new sign-in link.</p></section></main>`);

  r.get("/:clinicId/login", (req, res) => {
    const clinic = clinicOf(res);
    const next = safeNext(clinic, req.query.next);
    if (sessionUser(ctx.db, clinic.id, readCookie(req, COOKIE), now())) return void res.redirect(303, next);
    const note = req.query.old
      ? "The shared dashboard link has been replaced by personal sign-ins. Sign in with your own mobile number and password."
      : !clinicUsesLogins(ctx.db, clinic.id)
        ? "This clinic has no sign-ins yet. Use the dashboard link you were given, or ask for an owner sign-in to be set up."
        : undefined;
    res.send(loginPage(clinic, { next, note }));
  });

  r.post("/:clinicId/login", (req, res) => {
    const clinic = clinicOf(res);
    const phone = normalizePhone(String(req.body.phone ?? ""));
    const next = safeNext(clinic, req.body.next);
    const ip = req.ip ?? "unknown";
    if (limiter.blocked(clinic.id, phone, ip, now())) {
      return void res.status(429).send(loginPage(clinic, { next, phone: String(req.body.phone ?? ""), error: "Too many wrong tries. Wait 15 minutes, or ask the owner for a new sign-in link." }));
    }
    const user = checkLogin(ctx.db, clinic.id, phone, String(req.body.password ?? ""));
    if (!user) {
      limiter.fail(clinic.id, phone, ip, now());
      return void res.status(401).send(loginPage(clinic, { next, phone: String(req.body.phone ?? ""), error: "Wrong mobile number or password." }));
    }
    limiter.succeed(clinic.id, phone);
    signIn(res, clinic, user);
    logActivity(ctx.db, clinic.id, user.id, "Signed in", "", now());
    res.redirect(303, next);
  });

  r.get("/:clinicId/setup/:token", (req, res) => {
    const clinic = clinicOf(res);
    const user = staffBySetupToken(ctx.db, clinic.id, String(req.params.token), now());
    if (!user) return void res.status(404).send(page("Link expired", `<main><section>This sign-in link has expired or was already used. Ask the clinic owner for a new one.</section></main>`));
    res.send(setupPage(clinic, user, String(req.params.token)));
  });

  const setupPage = (clinic: ClinicProfile, user: StaffUser, token: string, error?: string) =>
    page(`Set your password · ${clinic.name}`, `<header><h1>${esc(clinic.name)}</h1></header><main><section>
      <h2>Namaste ${esc(user.name)}, choose a password</h2>
      <p class="muted">You will sign in to the clinic dashboard with your mobile number (+${esc(user.phone)}) and this password.</p>
      ${error ? `<p class="error">${esc(error)}</p>` : ""}
      <form method="post" action="/dashboard/${clinic.id}/setup/${esc(token)}">
        <input type="text" name="username" value="${esc(user.phone)}" autocomplete="username" hidden>
        <label for="password">New password (at least 8 characters)</label>
        <input type="password" id="password" name="password" autocomplete="new-password" required minlength="8">
        <label for="confirm">Type it again</label>
        <input type="password" id="confirm" name="confirm" autocomplete="new-password" required minlength="8">
        <p><button class="btn main">Save and open the dashboard</button></p>
      </form></section></main>`);

  r.post("/:clinicId/setup/:token", (req, res) => {
    const clinic = clinicOf(res);
    const token = String(req.params.token);
    const user = staffBySetupToken(ctx.db, clinic.id, token, now());
    if (!user) return void res.status(404).send(page("Link expired", `<main><section>This sign-in link has expired or was already used. Ask the clinic owner for a new one.</section></main>`));
    const password = String(req.body.password ?? "");
    const problem = password !== String(req.body.confirm ?? "") ? "The two passwords are different." : passwordProblem(password);
    if (problem) return void res.status(400).send(setupPage(clinic, user, token, problem));
    setPassword(ctx.db, user, password);
    signIn(res, clinic, user);
    logActivity(ctx.db, clinic.id, user.id, "Set password", "", now());
    res.redirect(303, `/dashboard/${clinic.id}`);
  });

  r.post("/:clinicId/logout", (req, res) => {
    const clinic = clinicOf(res);
    endSession(ctx.db, readCookie(req, COOKIE));
    setCookie(res, clinic, "", 0);
    res.redirect(303, `/dashboard/${clinic.id}/login`);
  });

  // ---------- shared page parts ----------

  const header = (res: Response, title: string, backLink?: string) => {
    const clinic = clinicOf(res);
    const auth = authOf(res);
    const nav = navFor(clinic, auth);
    const right = auth.user
      ? `<span class="who">${esc(auth.user.name)}${auth.user.role === "owner" ? ` · <a href="${nav.link("/staff")}">Staff</a>` : ""} · ${nav.post("/logout", "Sign out", "link")}</span>`
      : "";
    return `<header><div>${backLink ? `<a href="${backLink}">◀ Back</a> ` : ""}<h1>${esc(title)}</h1></div>${right}</header>
      ${auth.key ? `<main style="padding-bottom:0"><p class="note">You are using the shared clinic link. Ask the owner to set up personal sign-ins, so the clinic can see who did what.</p></main>` : ""}`;
  };

  // ---------- day view ----------

  r.get("/:clinicId", (req, res) => {
    const clinic = clinicOf(res);
    const nav = navFor(clinic, authOf(res));
    const t = now();
    const today = localParts(t, clinic.timezone).date;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date)) ? String(req.query.date) : today;

    const appts = appointmentsOn(ctx.db, clinic.id, date);
    const apptRows = appts.map((a) => `<tr>
      <td><b>${esc(friendly(a.date, a.time).split(", ").at(-1))}</b></td>
      <td>${esc(a.patient_name)}<br><a class="muted" href="${nav.link(`/chat/${a.wa_id}`)}">+${esc(a.wa_id)}</a>${a.reason ? `<br><span class="muted">${esc(a.reason)}</span>` : ""}</td>
      <td>${statusTag(a.status)}<br>${(["attended", "no_show", "cancelled"] as const)
        .filter((s) => s !== a.status)
        .map((s) => nav.post(`/appointments/${a.id}/status`, actionLabel[s], "btn",
          `<input type="hidden" name="status" value="${s}"><input type="hidden" name="date" value="${date}">`)).join(" ")}</td></tr>`).join("");

    const open = openHandovers(ctx.db, clinic.id);
    const handovers = open.slice(0, 20).map((h) => `<tr>
      <td><span class="tag ${h.kind === "urgent" ? "urgent" : ""}">${esc(h.kind)}</span></td>
      <td>${esc(h.reason)}<br><a href="${nav.link(`/chat/${h.wa_id}`)}">Open chat +${esc(h.wa_id)}</a></td></tr>`).join("");

    const chats = recentChats(ctx.db, clinic.id, 25).map((c) => `<tr>
      <td><a href="${nav.link(`/chat/${c.wa_id}`)}">${esc(c.name || "+" + c.wa_id)}</a>${c.paused_until > t ? ' <span class="tag">Staff</span>' : ""}</td>
      <td class="muted">${esc(c.last_body.slice(0, 80))}</td></tr>`).join("");

    res.send(page(`${clinic.name} dashboard`, `${header(res, clinic.name)}<main>
      <section><h2>Appointments: ${esc(friendly(date, "00:00").split(",")[0])} ${date === today ? "(today)" : ""}</h2>
        <p><a class="btn" href="${nav.link(`?date=${addDays(date, -1)}`)}">◀ Prev</a>
        <a class="btn" href="${nav.link(`?date=${today}`)}">Today</a>
        <a class="btn" href="${nav.link(`?date=${addDays(date, 1)}`)}">Next ▶</a></p>
        ${apptRows ? `<table>${apptRows}</table>` : '<p class="muted">No appointments.</p>'}</section>
      <section><h2>Needs attention (${open.length})</h2>
        ${handovers ? `<table>${handovers}</table>` : '<p class="muted">Nothing pending. 🎉</p>'}</section>
      <section><h2>Recent chats</h2>${chats ? `<table>${chats}</table>` : '<p class="muted">No chats yet.</p>'}</section>
    </main>`));
  });

  r.post("/:clinicId/appointments/:id/status", (req, res) => {
    const clinic = clinicOf(res);
    const nav = navFor(clinic, authOf(res));
    const appt = getAppointment(ctx.db, Number(req.params.id));
    const status = String(req.body.status) as AppointmentStatus;
    if (appt && appt.clinic_id === clinic.id && ["attended", "no_show", "cancelled", "confirmed", "booked"].includes(status)) {
      setAppointmentStatus(ctx.db, appt.id, status);
      log(res, `Marked ${actionLabel[status] ?? status}`, `#${appt.id} ${appt.patient_name}, ${friendly(appt.date, appt.time)}`);
    }
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body.date)) ? `?date=${req.body.date}` : "";
    res.redirect(303, nav.link(date));
  });

  // ---------- one chat ----------

  r.get("/:clinicId/chat/:waId", (req, res) => {
    const clinic = clinicOf(res);
    const nav = navFor(clinic, authOf(res));
    const waId = String(req.params.waId);
    const patient = getPatient(ctx.db, clinic.id, waId);
    if (!patient) return void res.status(404).send(page("Not found", "<main><section>No such chat.</section></main>"));
    const t = now();
    const paused = patient.paused_until > t;
    const windowOpen = t - patient.last_inbound_at < 24 * HOUR;
    const msgs = recentMessages(ctx.db, clinic.id, waId, 100).map((m) =>
      `<div class="msg ${m.sender}"><span class="muted">${m.sender === "bot" ? "Bot" : m.sender === "staff" ? "Staff" : m.sender === "patient" ? "Patient" : ""} · ${esc(new Date(m.created_at).toLocaleString("en-IN", { timeZone: clinic.timezone, hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" }))}</span><br>${esc(m.body)}</div>`).join("");
    res.send(page(`Chat with ${patient.name ?? waId}`, `${header(res, `${patient.name || "Patient"} · +${waId}`, nav.link())}<main>
      <section>${paused ? "🧑‍⚕️ Staff are handling this chat. The bot is quiet." : "🤖 The bot is answering this chat."}
        <p>${paused ? nav.post(`/chat/${waId}/release`, "Hand back to bot", "btn main") : nav.post(`/chat/${waId}/takeover`, "Take over chat", "btn main")}
        ${nav.post(`/chat/${waId}/resolve`, "Mark issues done")}</p></section>
      <section>${msgs || '<p class="muted">No messages.</p>'}</section>
      <section><h2>Reply as clinic</h2>
        ${windowOpen ? `<form method="post" action="${nav.base}/chat/${waId}/reply">${nav.hidden()}
          <textarea name="text" rows="3" required maxlength="2000"></textarea><p><button class="btn main">Send on WhatsApp</button></p></form>`
          : '<p class="muted">The patient last wrote more than 24 hours ago, so WhatsApp only allows approved templates. Please call them instead.</p>'}
      </section></main>`));
  });

  const back = (res: Response, waId: string) => res.redirect(303, navFor(clinicOf(res), authOf(res)).link(`/chat/${waId}`));

  r.post("/:clinicId/chat/:waId/takeover", (req, res) => {
    const waId = String(req.params.waId);
    setPausedUntil(ctx.db, clinicOf(res).id, waId, FAR_FUTURE);
    log(res, "Took over chat", `+${waId}`);
    back(res, waId);
  });

  r.post("/:clinicId/chat/:waId/release", (req, res) => {
    const waId = String(req.params.waId);
    setPausedUntil(ctx.db, clinicOf(res).id, waId, 0);
    resolveHandovers(ctx.db, clinicOf(res).id, waId);
    log(res, "Handed chat back to bot", `+${waId}`);
    back(res, waId);
  });

  r.post("/:clinicId/chat/:waId/resolve", (req, res) => {
    const waId = String(req.params.waId);
    resolveHandovers(ctx.db, clinicOf(res).id, waId);
    log(res, "Marked issues done", `+${waId}`);
    back(res, waId);
  });

  r.post("/:clinicId/chat/:waId/reply", async (req, res) => {
    const clinic = clinicOf(res);
    const waId = String(req.params.waId);
    const text = String(req.body.text ?? "").trim().slice(0, 2000);
    const patient = getPatient(ctx.db, clinic.id, waId);
    const t = now();
    if (patient && text && t - patient.last_inbound_at < 24 * HOUR) {
      try {
        await ctx.sender.sendText(clinic, waId, text);
        addMessage(ctx.db, clinic.id, waId, "staff", text, t);
        log(res, "Replied", `+${waId}: ${text.slice(0, 120)}`);
        if (patient.paused_until < t + clinic.botPauseHours * HOUR) {
          setPausedUntil(ctx.db, clinic.id, waId, t + clinic.botPauseHours * HOUR);
        }
      } catch (err) {
        ctx.log?.("Staff reply failed", err);
        addMessage(ctx.db, clinic.id, waId, "system", `Sending failed: ${(err as Error).message.slice(0, 200)}`, t);
      }
    }
    back(res, waId);
  });

  // ---------- staff management (owners only) ----------

  r.use("/:clinicId/staff", (_req, res, next) => {
    if (authOf(res).user?.role === "owner") return next();
    res.status(403).send(page("Owners only", `${header(res, clinicOf(res).name)}<main><section>Only the clinic owner can manage sign-ins.</section></main>`));
  });

  const linkPage = (res: Response, user: StaffUser, token: string, fresh: boolean) => {
    const clinic = clinicOf(res);
    const nav = navFor(clinic, authOf(res));
    const link = `${config.publicBaseUrl}/dashboard/${clinic.id}/setup/${token}`;
    const text = `Namaste ${user.name}, this is your sign-in for the ${clinic.name} dashboard. Open it to choose your password (it works once, within 3 days): ${link}`;
    return page("Sign-in link", `${header(res, clinic.name, nav.link("/staff"))}<main><section>
      <h2>${fresh ? `${esc(user.name)} is added` : `New sign-in link for ${esc(user.name)}`}</h2>
      <p>Send this link to ${esc(user.name)} (+${esc(user.phone)}). It works once, within 3 days.${fresh ? "" : " Their old password and sign-ins have stopped working."}</p>
      <p class="copy">${esc(link)}</p>
      <p><a class="btn main" href="https://wa.me/${esc(user.phone)}?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">Send on WhatsApp</a></p>
      <p class="muted">Anyone with this link can set the password, so send it only to ${esc(user.name)}.</p>
    </section></main>`);
  };

  const staffPage = (res: Response, error?: string) => {
    const clinic = clinicOf(res);
    const auth = authOf(res);
    const nav = navFor(clinic, auth);
    const rows = listStaff(ctx.db, clinic.id).map((u) => `<tr>
      <td><b>${esc(u.name)}</b>${u.id === auth.user?.id ? " (you)" : ""}<br><span class="muted">+${esc(u.phone)}</span></td>
      <td><span class="tag">${u.role === "owner" ? "Owner" : "Staff"}</span><br><span class="muted">${u.password_hash ? "Signed up" : "Link not used yet"}</span></td>
      <td>${nav.post(`/staff/${u.id}/link`, "New sign-in link")}
        ${u.id === auth.user?.id ? "" : nav.post(`/staff/${u.id}/remove`, "Remove")}</td></tr>`).join("");
    const activity = recentActivity(ctx.db, clinic.id, 50).map((a) => `<tr>
      <td class="muted">${esc(new Date(a.created_at).toLocaleString("en-IN", { timeZone: clinic.timezone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}</td>
      <td><b>${esc(a.user_name ?? "Shared link")}</b>: ${esc(a.action)}${a.detail ? ` <span class="muted">${esc(a.detail)}</span>` : ""}</td></tr>`).join("");
    res.send(page(`Staff · ${clinic.name}`, `${header(res, clinic.name, nav.link())}<main>
      ${error ? `<p class="error">${esc(error)}</p>` : ""}
      <section><h2>Sign-ins</h2><table>${rows}</table></section>
      <section><h2>Add a person</h2>
        <form method="post" action="${nav.base}/staff">${nav.hidden()}
          <label for="name">Name</label><input type="text" id="name" name="name" required maxlength="60">
          <label for="phone">Mobile number</label><input type="tel" id="phone" name="phone" required placeholder="98000 11111">
          <label for="role">Role</label><select id="role" name="role"><option value="staff">Staff: dashboard and chats</option><option value="owner">Owner: also manages sign-ins</option></select>
          <p><button class="btn main">Add and get sign-in link</button></p>
        </form></section>
      <section><h2>Recent activity</h2>${activity ? `<table>${activity}</table>` : '<p class="muted">Nothing yet.</p>'}</section>
    </main>`));
  };

  r.get("/:clinicId/staff", (_req, res) => staffPage(res));
  const staffList = (_req: Request, res: Response, error: string) => staffPage(res.status(400), error);

  r.post("/:clinicId/staff", (req, res) => {
    const clinic = clinicOf(res);
    const role: Role = req.body.role === "owner" ? "owner" : "staff";
    const result = addStaff(ctx.db, clinic.id, { phone: String(req.body.phone ?? ""), name: String(req.body.name ?? ""), role }, now());
    if (!result.ok) return staffList(req, res, result.error);
    log(res, `Added ${role === "owner" ? "owner" : "staff"}`, `${result.user.name} (+${result.user.phone})`);
    res.send(linkPage(res, result.user, result.setupToken, true));
  });

  r.post("/:clinicId/staff/:id/link", (req, res) => {
    const clinic = clinicOf(res);
    const user = getStaff(ctx.db, clinic.id, Number(req.params.id));
    if (!user?.active) return staffList(req, res, "No such sign-in.");
    const token = issueSetupLink(ctx.db, user, now());
    log(res, "Made a new sign-in link", `${user.name} (+${user.phone})`);
    if (user.id === authOf(res).user?.id) setCookie(res, clinic, "", 0); // their own session just ended
    res.send(linkPage(res, user, token, false));
  });

  r.post("/:clinicId/staff/:id/remove", (req, res) => {
    const clinic = clinicOf(res);
    const id = Number(req.params.id);
    if (id === authOf(res).user?.id) return staffList(req, res, "You cannot remove yourself.");
    const user = getStaff(ctx.db, clinic.id, id);
    const result = removeStaff(ctx.db, clinic.id, id);
    if (!result.ok) return staffList(req, res, result.error!);
    log(res, "Removed", `${user!.name} (+${user!.phone})`);
    res.redirect(303, navFor(clinic, authOf(res)).link("/staff"));
  });

  return r;
}
