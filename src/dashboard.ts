import { pilotView } from "./pilot-view.js";
import { pilotAction, pilotFor, pilotMode, pilotProfile } from "./pilot.js";
import { recordAttempt, rehearsalReport } from "./rehearsal.js";
import { rehearsalView } from "./rehearsal-view.js";
import { alertProblems } from "./notifications.js";
import express, { type Request, type Response, type NextFunction } from "express";
import {
  LoginLimiter, type Role, SESSION_MS, type StaffUser, addStaff, checkLogin, clinicUsesLogins, endSession, getStaff,
  issueSetupLink, listStaff, logActivity, normalizePhone, passwordProblem, recentActivity, removeStaff, safeEqual,
  sessionUser, setPassword, staffByPhone, staffBySetupToken, startSession, createResetCode, useResetCode,
} from "./auth.js";
import type { ClinicProfile } from "./clinic.js";
import { config } from "./config.js";
import {
  type AppointmentStatus, calendarDiscrepancies, summaryProblems, addMessage, appointmentsOn, clinicById, getAppointment, getPatient, openHandovers, reviewStatuses, followUpsFor, cancelFollowUp, paymentsForAppointments,
  recentChats, recentMessages, resolveHandovers, setAppointmentStatus, setPatientLanguage, setPausedUntil,
} from "./db.js";
import type { AppCtx } from "./handler.js";
import { REVIEW_MAX_AGE_MS } from "./scheduler.js";
import { followUpNote, planFollowUp } from "./followups.js";
import { afterCancel, rupees, waiveDeposit } from "./deposits.js";
import { LANGUAGES, isLang, languageFor } from "./i18n.js";
import { type Doctor, calendarIds, doctorLabel, doctorsOf, findDoctor, multiDoctor } from "./doctors.js";
import { costSummary, inr, isOperator, RATES } from "./costs.js";
import { addDays, dayLabel, friendly, isCalendarDate, localParts, localToUtc, weekdayOf } from "./time.js";
import { waFormat } from "./demo.js";
import { CHECK, COPY_SCRIPT, authPage, esc, initials, kindPill, page, statusPill, topBar } from "./views.js";

const HOUR = 60 * 60 * 1000;
const FAR_FUTURE = 8_000_000_000_000;
const COOKIE = "staff_session";

export { esc };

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

/** 919800022222 -> "+91 98000 22222"; other numbers just get a +. */
function showPhone(p: string): string {
  return /^91\d{10}$/.test(p) ? `+91 ${p.slice(2, 7)} ${p.slice(7)}` : `+${p}`;
}

/** The day view to return to after a button: same day, same doctor filter. */
function backQuery(clinic: ClinicProfile, body: Record<string, unknown>): string {
  const q = new URLSearchParams();
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(body.date))) q.set("date", String(body.date));
  const doctor = String(body.doctor ?? "");
  if (doctor && multiDoctor(clinic) && clinic.doctors.some((d) => d.id === doctor)) q.set("doctor", doctor);
  const s = q.toString();
  return s ? `?${s}` : "";
}

const actionLabel: Record<string, string> = { attended: "Came", no_show: "No-show", cancelled: "Cancel" };

/** Chat page: start at the latest message; the reply box grows, Enter sends. */
const CHAT_SCRIPT = `const t=document.querySelector(".wa-thread");if(t)t.scrollTop=t.scrollHeight;
const a=document.querySelector(".wa-reply textarea");if(a){const g=()=>{a.style.height="auto";a.style.height=Math.min(a.scrollHeight,140)+"px"};a.addEventListener("input",g);
a.addEventListener("keydown",e=>{if(e.key==="Enter"&&!e.shiftKey&&a.value.trim()){e.preventDefault();a.form.requestSubmit()}})}`;

/** Small line icons (stroke follows the text colour). */
const svg = (d: string, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  calendar: '<rect x="3" y="4.5" width="18" height="16" rx="3"/><path d="M3 9.5h18M8 3v3M16 3v3"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.5 2.5 4.5-5"/>',
  bell: '<path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8"/><path d="M10.3 20a1.9 1.9 0 0 0 3.4 0"/>',
  rupee: '<path d="M6 4h12M6 9h12M14 20 7 13h2a4.5 4.5 0 0 0 0-9"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M21.5 20a6.5 6.5 0 0 0-4-6"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  chat: '<path d="M21 12a8 8 0 0 1-11.8 7L4 20l1.1-4.6A8 8 0 1 1 21 12z"/>',
  phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>',
  chart: '<path d="M3 20h18"/><path d="M6 16l4-5 3 3 5-7"/>',
  stethoscope: '<path d="M6 3v6a4 4 0 0 0 8 0V3"/><path d="M10 13v2a5 5 0 0 0 10 0v-2"/><circle cx="20" cy="11" r="2"/>',
};

export function dashboardRouter(ctx: AppCtx, opts: { secureCookies?: boolean } = {}): express.Router {
  const r = express.Router({ mergeParams: true });
  const secure = opts.secureCookies ?? config.publicBaseUrl.startsWith("https://");
  const limiter = new LoginLimiter();
  // Reset codes: 3 a number and 10 an address per hour, so nobody can flood a staff phone.
  const codeLimiter = new LoginLimiter(3, 10, HOUR);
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
    if (!clinic) return void res.status(404).send(page("Not found", `<main><section class="card"><p class="empty">Unknown clinic.</p></section></main>`));
    res.locals.clinic = clinic;
    if (req.path === "/login" || req.path.startsWith("/setup/") || req.path === "/forgot" || req.path === "/forgot/code") return next();

    const session = sessionUser(ctx.db, clinic.id, readCookie(req, COOKIE), now());
    if (session) {
      if (req.method === "POST" && !safeEqual(String(req.body?.csrf ?? ""), session.csrf)) {
        return void res.status(403).send(authPage("Page expired", clinic.name, `<h1>This page has expired</h1><p class="muted">Open the dashboard again and retry.</p><p style="margin-top:16px"><a class="btn primary block" href="/dashboard/${clinic.id}">Open the dashboard</a></p>`));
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
    if (req.method !== "GET") return void res.status(403).send(authPage("Sign in again", clinic.name, `<h1>Please sign in again</h1><p style="margin-top:16px"><a class="btn primary block" href="/dashboard/${clinic.id}/login">Go to sign-in</a></p>`));
    const url = new URL(req.originalUrl, "http://x");
    url.searchParams.delete("k");
    const back = encodeURIComponent(url.pathname + url.search);
    res.redirect(303, `/dashboard/${clinic.id}/login?next=${back}${keyOk ? "&old=1" : ""}`);
  });


  // ---------- sign in, set password, sign out ----------

  const loginPage = (clinic: ClinicProfile, o: { next: string; error?: string; note?: string; phone?: string }) =>
    authPage(`Sign in · ${clinic.name}`, clinic.name, `
      <h1>Staff sign-in</h1><p class="muted">${esc(clinic.name)} dashboard</p>
      ${o.note ? `<p class="alert note">${esc(o.note)}</p>` : ""}${o.error ? `<p class="alert error" role="alert">${esc(o.error)}</p>` : ""}
      <form method="post" action="/dashboard/${clinic.id}/login">
        <input type="hidden" name="next" value="${esc(o.next)}">
        <label for="phone">Mobile number</label>
        <input type="tel" id="phone" name="phone" autocomplete="username" inputmode="tel" required value="${esc(o.phone ?? "")}" placeholder="98000 11111">
        <label for="password">Password</label>
        <input type="password" id="password" name="password" autocomplete="current-password" required>
        <p style="margin:18px 0 6px"><button class="btn primary block">Sign in</button></p>
      </form>
      <p style="margin:14px 0 0;text-align:center"><a href="/dashboard/${clinic.id}/forgot">Forgot password?</a></p>`);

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
      return void res.status(429).send(loginPage(clinic, { next, phone: String(req.body.phone ?? ""), error: "Too many wrong tries. Wait 15 minutes, or tap Forgot password below." }));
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

  const expiredLink = (clinic: ClinicProfile) => authPage("Link expired", clinic.name, `
    <h1>This link has expired</h1>
    <p class="muted">Sign-in links work once, for a limited time. Tap Forgot password to get a code on WhatsApp, or ask the clinic owner for a new link.</p>
    <p style="margin-top:16px"><a class="btn primary block" href="/dashboard/${clinic.id}/forgot">Forgot password</a></p>
    <p style="margin-top:10px"><a class="btn block" href="/dashboard/${clinic.id}/login">Go to sign-in</a></p>`);

  const forgotPage = (clinic: ClinicProfile, o: { phone?: string; error?: string; note?: string } = {}) =>
    authPage(`Forgot password · ${clinic.name}`, clinic.name, `
      <h1>Forgot your password?</h1>
      <p class="muted">Type your mobile number. If it is a staff number for ${esc(clinic.name)}, we send a 6-digit code to it on WhatsApp.</p>
      ${o.note ? `<p class="alert note">${esc(o.note)}</p>` : ""}${o.error ? `<p class="alert error" role="alert">${esc(o.error)}</p>` : ""}
      <form method="post" action="/dashboard/${clinic.id}/forgot">
        <label for="phone">Mobile number</label>
        <input type="tel" id="phone" name="phone" autocomplete="username" inputmode="tel" required value="${esc(o.phone ?? "")}" placeholder="98000 11111">
        <p style="margin:18px 0 6px"><button class="btn primary block">Send code on WhatsApp</button></p>
      </form>
      <p class="muted small" style="margin:12px 0 0">No WhatsApp on this number? Ask the clinic owner for a new sign-in link.</p>
      <p style="margin:10px 0 0;text-align:center"><a href="/dashboard/${clinic.id}/login">Back to sign-in</a></p>`);

  const codePage = (clinic: ClinicProfile, phone: string, error?: string) =>
    authPage(`Enter code · ${clinic.name}`, clinic.name, `
      <h1>Enter the code</h1>
      <p class="muted">If ${esc(showPhone(phone))} is a staff number here, a 6-digit code is on its way on WhatsApp from ${esc(clinic.name)}. It works for 10 minutes.</p>
      ${error ? `<p class="alert error" role="alert">${esc(error)}</p>` : ""}
      <form method="post" action="/dashboard/${clinic.id}/forgot/code">
        <input type="hidden" name="phone" value="${esc(phone)}">
        <label for="code">6-digit code</label>
        <input type="text" id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" required>
        <p style="margin:18px 0 6px"><button class="btn primary block">Continue</button></p>
      </form>
      <p class="muted small" style="margin:12px 0 0">No code after a minute? <a href="/dashboard/${clinic.id}/forgot">Send a new one</a>, or ask the clinic owner for a new sign-in link.</p>`);

  r.get("/:clinicId/forgot", (_req, res) => {
    const clinic = clinicOf(res);
    const note = clinicUsesLogins(ctx.db, clinic.id) ? undefined
      : "This clinic has no sign-ins yet. Use the dashboard link you were given.";
    res.send(forgotPage(clinic, { note }));
  });

  r.post("/:clinicId/forgot", (req, res) => {
    const clinic = clinicOf(res);
    const typed = String(req.body.phone ?? "");
    const phone = normalizePhone(typed);
    if (phone.length < 10 || phone.length > 15) return void res.status(400).send(forgotPage(clinic, { phone: typed, error: "Type a mobile number, like 98000 11111." }));
    const ip = req.ip ?? "unknown";
    if (codeLimiter.blocked(clinic.id, phone, ip, now())) {
      return void res.status(429).send(forgotPage(clinic, { phone: typed, error: "Too many codes asked for. Wait an hour, or ask the clinic owner for a new sign-in link." }));
    }
    codeLimiter.fail(clinic.id, phone, ip, now());
    const user = staffByPhone(ctx.db, clinic.id, phone);
    if (user?.active) {
      const code = createResetCode(ctx.db, user, now());
      logActivity(ctx.db, clinic.id, user.id, "Asked for a password reset code", "", now());
      // Not awaited, so the answer takes the same time whether or not the number is staff.
      ctx.sender.sendAuthCode(clinic, user.phone, clinic.templates.loginCode, code).catch((err) => {
        console.error(`Password reset code for ${clinic.id} not sent: ${(err as Error).message}`);
        logActivity(ctx.db, clinic.id, user.id, "Password reset code could not be sent", `WhatsApp template ${clinic.templates.loginCode}`, now());
      });
    }
    // The same answer for every number, so this page can't be used to find out who works here.
    res.redirect(303, `/dashboard/${clinic.id}/forgot/code?phone=${phone}`);
  });

  r.get("/:clinicId/forgot/code", (req, res) => {
    const clinic = clinicOf(res);
    const phone = normalizePhone(String(req.query.phone ?? ""));
    if (!phone) return void res.redirect(303, `/dashboard/${clinic.id}/forgot`);
    res.send(codePage(clinic, phone));
  });

  r.post("/:clinicId/forgot/code", (req, res) => {
    const clinic = clinicOf(res);
    const phone = normalizePhone(String(req.body.phone ?? ""));
    const ip = req.ip ?? "unknown";
    if (limiter.blocked(clinic.id, phone, ip, now())) {
      return void res.status(429).send(codePage(clinic, phone, "Too many wrong tries. Wait 15 minutes, then ask for a new code."));
    }
    const result = useResetCode(ctx.db, clinic.id, phone, String(req.body.code ?? ""), now());
    if (!result.ok) {
      limiter.fail(clinic.id, phone, ip, now());
      return void res.status(400).send(codePage(clinic, phone, result.reason === "wrong"
        ? "That code is not right. Check the latest WhatsApp message and try again."
        : "This code has expired or was used up. Ask for a new one."));
    }
    limiter.succeed(clinic.id, phone);
    logActivity(ctx.db, clinic.id, result.user.id, "Confirmed a password reset code", "", now());
    res.redirect(303, `/dashboard/${clinic.id}/setup/${result.token}`);
  });

  const setupPage = (clinic: ClinicProfile, user: StaffUser, token: string, error?: string) =>
    authPage(`Set your password · ${clinic.name}`, clinic.name, `
      <h1>Namaste ${esc(user.name)}</h1>
      <p class="muted">Choose a password for the ${esc(clinic.name)} dashboard. You will sign in with your mobile number, ${esc(showPhone(user.phone))}.</p>
      ${error ? `<p class="alert error" role="alert">${esc(error)}</p>` : ""}
      <form method="post" action="/dashboard/${clinic.id}/setup/${esc(token)}">
        <input type="text" name="username" value="${esc(user.phone)}" autocomplete="username" hidden>
        <label for="password">New password</label>
        <input type="password" id="password" name="password" autocomplete="new-password" required minlength="8" aria-describedby="pwhelp">
        <p id="pwhelp" class="muted small" style="margin:6px 0 0">At least 8 characters. A short sentence is easy to remember.</p>
        <label for="confirm">Type it again</label>
        <input type="password" id="confirm" name="confirm" autocomplete="new-password" required minlength="8">
        <p style="margin:18px 0 0"><button class="btn primary block">Save and open the dashboard</button></p>
      </form>`);

  r.get("/:clinicId/setup/:token", (req, res) => {
    const clinic = clinicOf(res);
    const user = staffBySetupToken(ctx.db, clinic.id, String(req.params.token), now());
    if (!user) return void res.status(404).send(expiredLink(clinic));
    res.send(setupPage(clinic, user, String(req.params.token)));
  });

  r.post("/:clinicId/setup/:token", (req, res) => {
    const clinic = clinicOf(res);
    const token = String(req.params.token);
    const user = staffBySetupToken(ctx.db, clinic.id, token, now());
    if (!user) return void res.status(404).send(expiredLink(clinic));
    const password = String(req.body.password ?? "");
    const problem = password !== String(req.body.confirm ?? "") ? "The two passwords are different." : passwordProblem(password);
    if (problem) return void res.status(400).send(setupPage(clinic, user, token, problem));
    const reset = Boolean(user.password_hash);
    setPassword(ctx.db, user, password);
    signIn(res, clinic, user);
    logActivity(ctx.db, clinic.id, user.id, reset ? "Reset password" : "Set password", reset ? "other phones signed out" : "", now());
    res.redirect(303, `/dashboard/${clinic.id}`);
  });

  r.post("/:clinicId/logout", (req, res) => {
    const clinic = clinicOf(res);
    endSession(ctx.db, readCookie(req, COOKIE));
    setCookie(res, clinic, "", 0);
    res.redirect(303, `/dashboard/${clinic.id}/login`);
  });

  // ---------- shared page parts ----------

  /** Top bar, back link and the shared-link notice for every signed-in page. */
  const shell = (res: Response, subtitle: string, body: string, back?: { href: string; label: string }, wide = false) => {
    const clinic = clinicOf(res);
    const auth = authOf(res);
    const nav = navFor(clinic, auth);
    // Tabs: the day view for everyone, Costs for operators, Staff for owners.
    const here = res.req.path.replace(/\/+$/, "");
    const tab = (path: string, label: string, icon: string, show = true) => {
      if (!show) return "";
      const on = path === "" ? here === `/${clinic.id}` : here.startsWith(`/${clinic.id}${path}`);
      return `<a href="${nav.link(path)}"${on ? ' class="on" aria-current="page"' : ""}>${svg(icon, 16)}${label}</a>`;
    };
    const tabs = `<nav class="tabs" aria-label="Pages">${tab("", "Today", ICON.calendar)}${tab("/rehearsal", "Rehearsal", ICON.checkCircle)}${tab("/pilot", "Pilot", ICON.chart)}${tab("/costs", "Costs", ICON.rupee, isOperator(auth.user?.phone))}${tab("/staff", "Staff", ICON.users, auth.user?.role === "owner")}</nav>`;
    const right = auth.user
      ? `<span class="avatar" title="${esc(auth.user.name)}">${esc(initials(auth.user.name))}</span><span class="name-label">${esc(auth.user.name)}</span>
         ${nav.post("/logout", "Sign out", "")}`
      : "";
    const mode = pilotMode(ctx.db, clinic, now());
    const banner = mode.pilot && auth.user ? `<div class="alert ${mode.manual ? "note" : "ok"}">
      <a href="${nav.link("/pilot")}">Supervised pilot</a> · ${mode.manual ? "Staff handling · routine automation off" :
      nav.post("/pilot", "Pause automation", "btn danger", '<input type="hidden" name="action" value="pause">')}</div>` : "";
    return `${topBar(clinic.name, subtitle, right, auth.user ? tabs : "")}<main${wide ? ' class="wide"' : ""}>
      ${back ? `<a class="back" href="${back.href}">← ${esc(back.label)}</a>` : ""}
      ${auth.key ? `<p class="alert note" style="margin-top:12px">You are using the shared clinic link. Ask the owner to set up personal sign-ins, so the clinic can see who did what.</p>` : ""}
      ${banner}${body}</main>`;
  };
  const fmtTime = (clinic: ClinicProfile, ms: number) =>
    new Date(ms).toLocaleString("en-IN", { timeZone: clinic.timezone, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

  // Rehearsal evidence must be attributable to a personal sign-in.
  r.use("/:clinicId/rehearsal", (_req, res, next) => {
    if (!authOf(res).user) return void res.status(403).send("Sign in with a staff account to record a rehearsal.");
    next();
  });

  r.get("/:clinicId/rehearsal", (req, res) => {
    const auth = authOf(res);
    const body = rehearsalView(ctx.db, clinicOf(res), auth.user!, auth.csrf, req.query.language);
    res.send(page("Phone rehearsal", shell(res, "Phone rehearsal", body)));
  });

  r.post("/:clinicId/rehearsal", (req, res) => {
    const clinic = clinicOf(res);
    const code = recordAttempt(ctx.db, clinic, authOf(res).user!, config, req.body, now());
    const base = `/dashboard/${clinic.id}/rehearsal`;
    if (code !== 303) {
      const error = code === 409 ? "This checklist has changed or setup is incomplete." : "Invalid rehearsal result.";
      return void res.status(code).send(page("Rehearsal", shell(res, "Phone rehearsal",
        `<p class="alert error">${error} <a href="${base}">Refresh the checklist</a></p>`)));
    }
    res.redirect(303, `${base}?language=${req.body.language}#${req.body.step}`);
  });

  r.get("/:clinicId/rehearsal/report", (_req, res) => {
    if (authOf(res).user?.role !== "owner") return void res.sendStatus(403);
    const clinic = clinicOf(res);
    res.attachment("phone-rehearsal.json").json(rehearsalReport(ctx.db, clinic, config));
  });

  r.use("/:clinicId/pilot", (_req, res, next) => {
    if (!authOf(res).user) return void res.status(403).send("A personal sign-in is required.");
    next();
  });

  r.get("/:clinicId/pilot", (req, res) => {
    const auth = authOf(res);
    const body = pilotView(ctx.db, clinicOf(res), auth.user!, auth.csrf, now(), req.query.day);
    res.send(page("Supervised pilot", shell(res, "Supervised pilot", body)));
  });

  r.post("/:clinicId/pilot", (req, res) => {
    const clinic = clinicOf(res);
    const status = pilotAction(ctx.db, clinic, authOf(res).user!, req.body, now());
    const base = `/dashboard/${clinic.id}/pilot`;
    if (status !== 303) {
      const error = status === 403 ? "Owner permission required." : status === 409
        ? "The pilot changed or a required check is incomplete." : "Invalid pilot entry.";
      return void res.status(status).send(page("Pilot", shell(res, "Supervised pilot",
        `<p class="alert error">${error} <a href="${base}">Refresh pilot</a></p>`)));
    }
    res.redirect(303, req.body.action === "review" ? `${base}?day=${req.body.day}` : base);
  });

  // ---------- day view ----------

  r.get("/:clinicId", (req, res) => {
    const original = clinicOf(res);
    const clinic = pilotFor(ctx.db, original.id) ? pilotProfile(original) : original;
    const nav = navFor(clinic, authOf(res));
    const t = now();
    const today = localParts(t, clinic.timezone).date;
    const date = isCalendarDate(String(req.query.date)) ? String(req.query.date) : today;

    // With several doctors: one doctor's calendar (?doctor=id) or everyone's.
    const multi = multiDoctor(clinic);
    const doctor = multi && req.query.doctor ? findDoctor(clinic, String(req.query.doctor)) : undefined;
    const dq = doctor ? `&doctor=${encodeURIComponent(doctor.id)}` : "";
    const allAppts = appointmentsOn(ctx.db, clinic.id, date);
    const inCalendar = (d: Doctor) => {
      const ids = calendarIds(clinic, d);
      return (a: (typeof allAppts)[number]) => !ids || ids.includes(a.doctor_id);
    };
    const appts = doctor ? allAppts.filter(inCalendar(doctor)) : allAppts;
    const dayFields = `<input type="hidden" name="date" value="${date}">${doctor ? `<input type="hidden" name="doctor" value="${esc(doctor.id)}">` : ""}`;
    const doctorChips = multi ? `<nav class="chips" aria-label="Doctor">${[
      `<a class="chip${doctor ? "" : " on"}" href="${nav.link(`?date=${date}`)}"${doctor ? "" : ' aria-current="page"'}>All<span>${allAppts.length}</span></a>`,
      ...doctorsOf(clinic).map((d) => {
        const on = doctor?.id === d.id;
        return `<a class="chip${on ? " on" : ""}" href="${nav.link(`?date=${date}&doctor=${encodeURIComponent(d.id)}`)}"${on ? ' aria-current="page"' : ""}>${esc(d.name)}<span>${allAppts.filter(inCalendar(d)).length}</span></a>`;
      }),
    ].join("")}</nav>` : "";
    const reviews = reviewStatuses(ctx.db, appts.map((a) => a.id));
    const followUps = followUpsFor(ctx.db, appts.map((a) => a.id));
    const deposits = paymentsForAppointments(ctx.db, appts.map((a) => a.id));
    const depositPill = (a: (typeof appts)[number]) => {
      const p = deposits.get(a.id);
      if (!p) return "";
      const amount = rupees(p.amount_paise);
      const label: Partial<Record<typeof p.status, [string, string]>> = {
        new: [`Awaiting ${amount}`, "pay-wait"], awaiting: [`Awaiting ${amount}`, "pay-wait"], paid: [`${amount} paid`, "pay-ok"],
        refund_due: [`${amount} paid · refund?`, "pay-wait"], waived: ["Deposit skipped", "pay-off"],
      };
      const l = label[p.status];
      return l ? ` <span class="pill ${l[1]}">${esc(l[0])}</span>` : "";
    };
    const waiveButton = (a: (typeof appts)[number]) => {
      const p = deposits.get(a.id);
      return p && (p.status === "new" || p.status === "awaiting")
        ? nav.post(`/appointments/${a.id}/waive-deposit`, "Skip deposit", "btn sm", `${dayFields}`)
        : "";
    };
    const followUpBlock = (a: (typeof appts)[number]) => {
      if (a.status !== "attended" || clinic.followUps.rules.length === 0) return "";
      const fu = followUps.get(a.id);
      const note = `<div class="meta followup">${esc(followUpNote(fu, today))}</div>`;
      // Only a follow-up that has not gone out yet can be changed.
      if (fu && fu.status !== "pending" && fu.status !== "cancelled") return note;
      const current = fu?.status === "pending" ? fu.rule_name : "none";
      const options = [...clinic.followUps.rules.map((r) => [r.name, r.name]), ["none", "No follow-up"]]
        .map(([v, label]) => `<option value="${esc(v)}"${v === current ? " selected" : ""}>${esc(label)}</option>`).join("");
      return `${note}<form class="followup-form" method="post" action="${nav.base}/appointments/${a.id}/follow-up">${nav.hidden()}
        ${dayFields}<select name="rule" aria-label="Follow-up for ${esc(a.patient_name)}">${options}</select>
        <button class="btn sm">Save</button></form>`;
    };
    const reviewNote = (a: (typeof appts)[number]) => {
      if (a.status !== "attended" || !clinic.reviews.link) return "";
      const st = reviews.get(a.id);
      const text = st === "sent" ? "Google review asked" : st === "skipped_recent" ? "Review asked on an earlier visit"
        : st === "failed" ? "Review request could not be sent"
        : t - a.start_at > REVIEW_MAX_AGE_MS ? "Marked too late for a review request" : "Review request goes out later";
      return ` · <span class="review r-${st ?? "pending"}">${text}</span>`;
    };
    const reminderNote = (a: (typeof appts)[number]) => {
      const entries = (["evening", "short"] as const).flatMap(kind => {
        const state = a[`${kind}_reminder_state`];
        if (state === "pending" || state === "legacy") return [];
        const label = state === "accepted" ? "accepted by WhatsApp" : state;
        return [`${kind === "evening" ? "Evening" : "2-hour"} reminder ${label}`];
      });
      return entries.length ? `<div class="meta">${esc(entries.join(" · "))}</div>` : "";
    };
    const apptRows = appts.map((a) => {
      const [hm, ampm] = (friendly(a.date, a.time).split(", ").at(-1) ?? "").split(" ");
      const look: Record<string, [string, string]> = { attended: ["btn sm ok", ICON.check], no_show: ["btn sm warn", ICON.x], cancelled: ["btn sm danger", ICON.x] };
      const buttons = (["attended", "no_show", "cancelled"] as const).filter((s) => s !== a.status)
        .map((s) => nav.post(`/appointments/${a.id}/status`, `${svg(look[s][1], 15)}${actionLabel[s]}`, look[s][0],
          `<input type="hidden" name="status" value="${s}">${dayFields}`)).join("");
      const doc = multi && !doctor ? `<span class="tag">${svg(ICON.stethoscope, 13)}${esc(doctorLabel(clinic, a.doctor_id))}</span>` : "";
      return `<li class="appt st-${esc(a.status)}"><div class="when">${esc(hm)}<span>${esc(ampm)}</span></div>
        <div class="grow"><div class="who"><span class="avatar">${esc(initials(a.patient_name))}</span><span class="name">${esc(a.patient_name)}</span> ${statusPill(a.status)}${depositPill(a)}</div>
          <div class="meta" style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px;align-items:center">${doc}<a class="tag" href="${nav.link(`/chat/${a.wa_id}`)}" style="text-decoration:none">${svg(ICON.chat, 13)}${esc(showPhone(a.wa_id))}</a>${a.reason ? `<span class="tag">${esc(a.reason)}</span>` : ""}${reviewNote(a).replace(/^ · /, "")}</div>
          ${reminderNote(a)}
          ${followUpBlock(a)}
          <div class="actions">${buttons}${waiveButton(a)}</div></div></li>`;
    }).join("");
    const expected = appts.filter((a) => a.status === "booked" || a.status === "confirmed").length;
    const confirmed = appts.filter((a) => a.status === "confirmed").length;

    const open = openHandovers(ctx.db, clinic.id);
    const conflicts = calendarDiscrepancies(ctx.db, clinic, t);
    const calendarAlerts = conflicts.map(a => {
      const actual = localParts(a.start_at, clinic.timezone);
      return `<div class="hand"><div class="grow"><b>Check visit #${a.id}</b>
        <div>Recorded as ${esc(a.date)} ${esc(a.time)}, but scheduled for ${esc(actual.date)} ${esc(actual.time)}.
        Confirm the correct time with the patient before sending reminders.</div></div>
        <a class="btn sm primary" href="${nav.link(`/chat/${encodeURIComponent(a.wa_id)}`)}">Open chat</a></div>`;
    }).join("");
    const problems = summaryProblems(ctx.db, clinic.id, addDays(today, -1))
      .filter(r => r.state === "failed" || r.date < today);
    const summaryAlerts = problems.map(r => `<div class="hand"><div class="grow"><b>Daily summary failed</b>
      <div>${esc(r.date)} · Staff number ending ${esc(r.phone.slice(-4))}. Check WhatsApp settings and share the summary manually.</div>
      </div></div>`).join("");
    const attention = open.length + conflicts.length + problems.length;
    const alerts = alertProblems(ctx.db, clinic.id);
    const handovers = open.map((h) => `<div class="hand">
      <div class="grow"><div>${kindPill(h.kind)}</div><div style="margin-top:6px">${esc(h.reason)}</div>
        ${alerts.filter(a => a.handover_id === h.id).map(a => `<div><b>Staff alert failed</b> · Number ending ${esc(a.staff.slice(-4))}
          · Attempts ${a.attempts} · ${a.state === "pending" ? "Retry scheduled" : "Check WhatsApp"}. Contact staff directly. Mark issues done in chat after follow-up.</div>`).join("")}
        <div class="meta">${esc(showPhone(h.wa_id))} · ${esc(fmtTime(clinic, h.created_at))}</div></div>
      <a class="btn sm primary" href="${nav.link(`/chat/${h.wa_id}`)}">Open chat</a></div>`).join("");

    const chats = recentChats(ctx.db, clinic.id, 25).map((c) => `<li><a href="${nav.link(`/chat/${c.wa_id}`)}">
      <span class="avatar">${esc(initials(c.name || c.wa_id.slice(-2)))}</span>
      <div class="grow"><div class="name">${esc(c.name || showPhone(c.wa_id))}${c.paused_until > t ? ' <span class="pill k-patient_request">Staff</span>' : ""}</div>
        <div class="last">${esc(c.last_body.slice(0, 90))}</div></div>
      <span class="t">${esc(fmtTime(clinic, c.last_at).split(", ").at(-1))}</span></a></li>`).join("");

    // The week around the chosen day, Monday first, with each day's appointments (cancelled ones left out).
    const monday = addDays(date, -((["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const).indexOf(weekdayOf(date))));
    const week = Array.from({ length: 7 }, (_, i) => {
      const d = addDays(monday, i);
      const list = d === date ? allAppts : appointmentsOn(ctx.db, clinic.id, d);
      const n = (doctor ? list.filter(inCalendar(doctor)) : list).filter((a) => a.status !== "cancelled").length;
      const [dow, dd] = dayLabel(d).split(" ");
      const cls = ["wd", d === date ? "on" : "", d === today ? "today" : ""].filter(Boolean).join(" ");
      return `<a class="${cls}" href="${nav.link(`?date=${d}${dq}`)}"${d === date ? ' aria-current="date"' : ""}><small>${esc(dow)}</small><b>${esc(dd)}</b><i class="${n ? "has" : ""}">${n}</i></a>`;
    }).join("");
    const empty = (icon: string, text: string) => `<div class="emptybox"><span class="ic">${svg(icon, 24)}</span>${text}</div>`;

    res.send(page(`${clinic.name} dashboard`, shell(res, "Dashboard", `<div class="dash">
      <div class="col">
      <section class="card">
        <div class="dayhead">
          <div><h1>${esc(dayLabel(date))}</h1><div class="sub2">${date === today ? "Today" : `<a href="${nav.link(`?date=${today}${dq}`)}">Back to today</a>`}</div></div>
          <div class="arrows">
            <a class="iconbtn" href="${nav.link(`?date=${addDays(date, -1)}${dq}`)}" aria-label="Previous day">‹</a>
            ${date === today ? "" : `<a class="todaybtn" href="${nav.link(`?date=${today}${dq}`)}">Today</a>`}
            <a class="iconbtn" href="${nav.link(`?date=${addDays(date, 1)}${dq}`)}" aria-label="Next day">›</a>
          </div>
        </div>
        <nav class="week" aria-label="This week">${week}</nav>
        ${doctorChips}
        <div class="tiles">
          <div class="tile"><span class="ic g">${svg(ICON.calendar, 20)}</span><div><b>${expected}</b><span>Expected</span></div></div>
          <div class="tile"><span class="ic b">${svg(ICON.checkCircle, 20)}</span><div><b>${confirmed}</b><span>Confirmed</span></div></div>
          <div class="tile${attention ? " alert-on" : ""}"><span class="ic ${attention ? "r" : "a"}">${svg(ICON.bell, 20)}</span><div><b>${attention}</b><span>Need attention</span></div></div>
        </div>
      </section>
      <section class="card"><div class="card-head"><h2>${doctor ? `${esc(doctor.name)}'s appointments` : "Appointments"}<span class="count">${appts.length}</span></h2></div>
        ${apptRows ? `<ul class="appts">${apptRows}</ul>` : empty(ICON.calendar, "No appointments on this day.")}</section>
      </div>
      <div class="col side">
      <section class="card"><div class="card-head"><h2>Needs attention<span class="count">${attention}</span></h2></div>
        ${calendarAlerts + summaryAlerts + handovers || empty(ICON.checkCircle, "Nothing pending. 🎉")}</section>
      <section class="card"><div class="card-head"><h2>Recent chats</h2></div>
        ${chats ? `<ul class="chatlist">${chats}</ul>` : empty(ICON.chat, "No chats yet.")}</section>
      </div></div>`, undefined, true)));
  });

  r.post("/:clinicId/appointments/:id/status", async (req, res) => {
    const clinic = clinicOf(res);
    const nav = navFor(clinic, authOf(res));
    const appt = getAppointment(ctx.db, Number(req.params.id));
    const status = String(req.body.status) as AppointmentStatus;
    if (appt && appt.clinic_id === clinic.id && ["attended", "no_show", "cancelled", "confirmed", "booked"].includes(status)) {
      setAppointmentStatus(ctx.db, appt.id, status);
      log(res, `Marked ${actionLabel[status] ?? status}`, `#${appt.id} ${appt.patient_name}, ${friendly(appt.date, appt.time)}`);
      if (status === "attended" && !pilotFor(ctx.db, clinic.id)) planFollowUp(ctx, clinic, appt, now());
      else cancelFollowUp(ctx.db, appt.id, now());
      if (status === "cancelled") await afterCancel(ctx, clinic, appt.id, now());
    }
    res.redirect(303, nav.link(backQuery(clinic, req.body)));
  });

  r.post("/:clinicId/appointments/:id/waive-deposit", async (req, res) => {
    const clinic = clinicOf(res);
    const nav = navFor(clinic, authOf(res));
    const appt = getAppointment(ctx.db, Number(req.params.id));
    if (appt && appt.clinic_id === clinic.id && await waiveDeposit(ctx, clinic, appt.id, now())) {
      log(res, "Skipped deposit", `#${appt.id} ${appt.patient_name}, ${friendly(appt.date, appt.time)}`);
    }
    res.redirect(303, nav.link(backQuery(clinic, req.body)));
  });

  r.post("/:clinicId/appointments/:id/follow-up", (req, res) => {
    const clinic = clinicOf(res);
    const nav = navFor(clinic, authOf(res));
    const appt = getAppointment(ctx.db, Number(req.params.id));
    const rule = String(req.body.rule ?? "");
    const known = !pilotFor(ctx.db, clinic.id) && (rule === "none" || clinic.followUps.rules.some((r) => r.name === rule));
    if (appt && appt.clinic_id === clinic.id && appt.status === "attended" && known) {
      const fu = planFollowUp(ctx, clinic, appt, now(), rule);
      log(res, fu ? `Set follow-up: ${fu.rule_name}` : "Removed follow-up", `#${appt.id} ${appt.patient_name}${fu ? `, due ${fu.due_date}` : ""}`);
    }
    res.redirect(303, nav.link(backQuery(clinic, req.body)));
  });

  // ---------- one chat ----------

  r.get("/:clinicId/chat/:waId", (req, res) => {
    const clinic = clinicOf(res);
    const nav = navFor(clinic, authOf(res));
    const waId = String(req.params.waId);
    const patient = getPatient(ctx.db, clinic.id, waId);
    if (!patient) return void res.status(404).send(page("Not found", shell(res, "Chat", '<section class="card"><p class="empty">No such chat.</p></section>', { href: nav.link(), label: "Dashboard" })));
    const t = now();
    const manual = pilotMode(ctx.db, clinic, t).manual;
    const paused = manual || patient.paused_until > t;
    const windowOpen = t - patient.last_inbound_at < 24 * HOUR;
    const who = { patient: "", bot: "Receptionist", staff: "Clinic staff", system: "" } as const;
    const dayOf = (ms: number) => localParts(ms, clinic.timezone).date;
    const today = dayOf(t);
    const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-IN", { timeZone: clinic.timezone, hour: "numeric", minute: "2-digit" });
    let lastDay = "";
    let lastSender = "";
    const msgs = recentMessages(ctx.db, clinic.id, waId, 100).map((m) => {
      const d = dayOf(m.created_at);
      const chip = d === lastDay ? "" : `<div class="wa-day"><span>${d === today ? "Today" : d === addDays(today, -1) ? "Yesterday" : esc(dayLabel(d))}</span></div>`;
      const first = chip !== "" || m.sender !== lastSender;
      lastDay = d; lastSender = m.sender;
      if (m.sender === "system") return `${chip}<div class="wa-sys">${esc(m.body)}</div>`;
      return `${chip}<div class="wa-m ${m.sender}${first ? " first" : ""}">${first && who[m.sender] ? `<span class="wa-who">${who[m.sender]}</span>` : ""}${waFormat(m.body)}<span class="wa-sp"></span><span class="wa-t">${esc(clock(m.created_at))}</span></div>`;
    }).join("");
    const name = patient.name || "Patient";
    const langCard = clinic.languages.length > 1 ? `<section class="card"><form class="lang-form" method="post" action="${nav.base}/chat/${waId}/language">${nav.hidden()}
        <label for="lang">Language for automatic messages</label>
        <select id="lang" name="language">${clinic.languages.map((l) => `<option value="${l}"${l === languageFor(clinic.languages, patient.language) ? " selected" : ""}>${esc(LANGUAGES[l])}</option>`).join("")}</select>
        <button class="btn sm">Save</button></form>
        <p class="muted small" style="margin:8px 0 0">${isLang(patient.language) ? `Patient writes in ${esc(LANGUAGES[patient.language])}.` : "Not known yet; set from the patient's messages."} Reminders, review requests and other automatic messages use this, with English below.</p></section>` : "";
    res.send(page(`Chat with ${patient.name ?? waId}`, shell(res, `${name} · ${showPhone(waId)}`, `<div class="dash">
      <div class="col">
      <section class="card wa-card">
        <div class="wa-head"><span class="avatar">${esc(initials(patient.name || waId.slice(-2)))}</span>
          <div class="grow"><div class="name">${esc(name)}</div><div class="meta">${esc(showPhone(waId))}</div></div>
          <span class="pill ${paused ? "k-patient_request" : "s-confirmed"}">${paused ? "Staff handling" : "Bot answering"}</span></div>
        <div class="wa-thread">${msgs || '<p class="empty">No messages.</p>'}</div>
        ${windowOpen ? `<form class="wa-reply" method="post" action="${nav.base}/chat/${waId}/reply">${nav.hidden()}
          <textarea name="text" rows="1" required maxlength="2000" placeholder="Reply as the clinic…" aria-label="Reply"></textarea>
          <button class="wa-send" aria-label="Send on WhatsApp"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z"/></svg></button></form>`
          : '<p class="wa-closed">The patient last wrote more than 24 hours ago, so WhatsApp only allows approved templates. Please call them instead.</p>'}
      </section>
      </div>
      <div class="col side">
      <section class="card">
        <div class="card-head"><h2>${paused ? "Staff are handling this chat" : "The bot is answering"}</h2></div>
        <p class="muted small" style="margin:0 0 12px">${manual ? "Routine automation is off for the clinic. Review the pilot before resuming." : paused ? "The bot stays quiet until you hand the chat back." : "Take over to reply yourself."}</p>
        <div class="actions" style="margin:0">${manual ? "" : paused ? nav.post(`/chat/${waId}/release`, "Hand back to bot", "btn sm primary") : nav.post(`/chat/${waId}/takeover`, "Take over chat", "btn sm primary")}
        ${nav.post(`/chat/${waId}/resolve`, "Mark issues done", "btn sm")}
        <a class="btn sm" href="tel:+${esc(waId)}">${svg(ICON.phone, 15)}Call</a></div>
      </section>
      ${langCard}
      </div></div>`, { href: nav.link(), label: "Dashboard" }, true), CHAT_SCRIPT));
  });

  const back = (res: Response, waId: string) => res.redirect(303, navFor(clinicOf(res), authOf(res)).link(`/chat/${waId}`));

  r.post("/:clinicId/chat/:waId/language", (req, res) => {
    const clinic = clinicOf(res);
    const waId = String(req.params.waId);
    const language = String(req.body.language ?? "");
    if (getPatient(ctx.db, clinic.id, waId) && clinic.languages.includes(language as never)) {
      setPatientLanguage(ctx.db, clinic.id, waId, language);
      log(res, "Set patient language", `+${waId}: ${LANGUAGES[language as keyof typeof LANGUAGES]}`);
    }
    back(res, waId);
  });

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

  // ---------- costs (operators only: what this clinic costs you to run) ----------

  r.get("/:clinicId/costs", (req, res) => {
    const clinic = clinicOf(res);
    const auth = authOf(res);
    const nav = navFor(clinic, auth);
    if (!isOperator(auth.user?.phone)) {
      return void res.status(404).send(page("Not found", shell(res, "Costs", `<section class="card"><p class="empty">Page not found.</p></section>`, { href: nav.link(), label: "Dashboard" })));
    }
    const t = now();
    const thisMonth = localParts(t, clinic.timezone).date.slice(0, 7);
    const asked = String(req.query.month ?? "");
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) && asked <= thisMonth ? asked : thisMonth;
    const shift = (m: string, by: number) => {
      const [y, mo] = m.split("-").map(Number);
      const d = new Date(Date.UTC(y, mo - 1 + by, 1));
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    };
    const from = localToUtc(`${month}-01`, "00:00", clinic.timezone);
    const to = localToUtc(`${shift(month, 1)}-01`, "00:00", clinic.timezone);
    const current = month === thisMonth;
    const elapsed = current ? Math.max(0, Math.min(1, (t - from) / (to - from))) : 1;
    const c = costSummary(ctx.db, clinic.id, from, Math.min(to, current ? t + 1 : to), elapsed);
    const label = new Date(from).toLocaleString("en-IN", { timeZone: clinic.timezone, month: "long", year: "numeric" });
    // A month's estimate once a few days have passed; earlier it would swing too much.
    const projected = current && t - from >= 3 * 24 * HOUR ? c.total / elapsed : null;
    const biggest = Math.max(0.0001, ...c.lines.map((l) => l.inr));
    const rows = c.lines.map((l) => `<li><div class="cost-row"><div class="grow"><div class="name">${esc(l.label)}</div><div class="meta">${esc(l.detail)}</div></div>
      <div class="amt">${l.inr ? inr(l.inr) : "₹0"}<span>${c.total > 0 ? Math.round((l.inr / c.total) * 100) : 0}%</span></div></div>
      <div class="share"><i style="width:${Math.round((l.inr / biggest) * 100)}%"></i></div></li>`).join("");
    const tile = (icon: string, cls: string, value: string, labelText: string) =>
      `<div class="tile"><span class="ic ${cls}">${svg(icon, 20)}</span><div><b>${value}</b><span>${labelText}</span></div></div>`;
    res.send(page(`Costs · ${clinic.name}`, shell(res, "Your running costs", `
      <div class="pagehead"><div><h1>Running costs</h1><div class="sub2">What ${esc(clinic.name)} costs you to run</div></div>
        <nav class="chips" style="margin:0" aria-label="Month"><a class="chip" href="${nav.link(`/costs?month=${shift(month, -1)}`)}">← Earlier</a>
          <span class="chip on">${esc(label)}</span>
          ${current ? "" : `<a class="chip" href="${nav.link(`/costs?month=${shift(month, 1)}`)}">Later →</a>`}</nav></div>
      <div class="tiles cost-tiles">
        ${tile(ICON.rupee, "g", inr(c.total), current ? "This month so far" : "Total")}
        ${tile(ICON.calendar, "b", c.perBooking === null ? "–" : inr(c.perBooking), `Per booking (${c.bookings} ${c.bookings === 1 ? "booking" : "bookings"})`)}
        ${projected === null ? "" : tile(ICON.chart, "a", inr(projected), "Whole month, at this pace")}
      </div>
      <section class="card" style="margin-top:16px"><div class="card-head"><h2>Where it goes</h2></div>
        <ul class="cost-list">${rows}</ul>
        <div class="cost-total"><span>Total</span><span>${inr(c.total)}</span></div></section>
      <p class="muted small" style="margin:12px 4px">Estimates at public prices of ${esc(RATES.asOf)} (₹${config.usdToInr} to the dollar). Your real bills are on the Anthropic, Meta, Sarvam and Render dashboards.
        ${c.rateNote ? esc(c.rateNote) : ""} Only you see this page; clinic staff do not.</p>`)));
  });

  // ---------- staff management (owners only) ----------

  r.use("/:clinicId/staff", (_req, res, next) => {
    if (authOf(res).user?.role === "owner") return next();
    const nav = navFor(clinicOf(res), authOf(res));
    res.status(403).send(page("Owners only", shell(res, "Staff", `<section class="card"><h2>Owners only</h2>
      <p class="muted" style="margin-bottom:0">Only the clinic owner can manage sign-ins.</p></section>`, { href: nav.link(), label: "Dashboard" })));
  });

  const linkPage = (res: Response, user: StaffUser, token: string, fresh: boolean) => {
    const clinic = clinicOf(res);
    const nav = navFor(clinic, authOf(res));
    const link = `${config.publicBaseUrl}/dashboard/${clinic.id}/setup/${token}`;
    const text = `Namaste ${user.name}, this is your sign-in for the ${clinic.name} dashboard. Open it to choose your password (it works once, within 3 days): ${link}`;
    return page("Sign-in link", shell(res, "Staff", `<section class="card">
      <div class="success">${CHECK}</div>
      <h1>${fresh ? `${esc(user.name)} is added` : `New sign-in link for ${esc(user.name)}`}</h1>
      <p class="muted">Send this link to ${esc(user.name)} on +${esc(user.phone)}. It works once, within 3 days.${fresh ? "" : " Their old password and sign-ins have stopped working."}</p>
      <p style="margin:16px 0 0"><a class="btn wa block" href="https://wa.me/${esc(user.phone)}?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">Send on WhatsApp</a></p>
      <div class="linkbox"><code>${esc(link)}</code><button type="button" class="btn" data-copy="${esc(link)}">Copy</button></div>
      <p class="alert note" style="margin:0">Anyone with this link can set the password, so send it only to ${esc(user.name)}.</p>
    </section>`, { href: nav.link("/staff"), label: "Staff" }), COPY_SCRIPT);
  };

  const staffPage = (res: Response, error?: string) => {
    const clinic = clinicOf(res);
    const auth = authOf(res);
    const nav = navFor(clinic, auth);
    const people = listStaff(ctx.db, clinic.id);
    const rows = people.map((u) => `<li class="person">
      <span class="avatar">${esc(initials(u.name))}</span>
      <div class="grow"><div class="who"><span class="name">${esc(u.name)}</span>${u.id === auth.user?.id ? ' <span class="muted">(you)</span>' : ""}
          <span class="pill ${u.role === "owner" ? "s-attended" : ""}">${u.role === "owner" ? "Owner" : "Staff"}</span></div>
        <div class="meta" style="margin-top:4px;display:flex;gap:10px;flex-wrap:wrap;align-items:center"><span>${esc(showPhone(u.phone))}</span>
          <span>${u.password_hash ? '<span class="dot"></span>Active' : '<span class="dot wait"></span>Link not used yet'}</span></div>
        <div class="actions">${nav.post(`/staff/${u.id}/link`, "New sign-in link", "btn sm")}
          ${u.id === auth.user?.id ? "" : nav.post(`/staff/${u.id}/remove`, "Remove", "btn sm danger")}</div></div></li>`).join("");
    const activity = recentActivity(ctx.db, clinic.id, 50).map((a) => `<li>
      <b>${esc(a.user_name ?? "Shared link")}</b> · ${esc(a.action)}${a.detail ? ` <span class="muted">${esc(a.detail)}</span>` : ""}
      <span class="when">${esc(fmtTime(clinic, a.created_at))}</span></li>`).join("");
    res.send(page(`Staff · ${clinic.name}`, shell(res, "Staff and sign-ins", `
      <div class="pagehead"><div><h1>Staff and sign-ins</h1><div class="sub2">Who can open the ${esc(clinic.name)} dashboard</div></div></div>
      ${error ? `<p class="alert error" role="alert" style="margin-top:12px">${esc(error)}</p>` : ""}
      <div class="dash" style="margin-top:16px">
      <div class="col">
      <section class="card"><div class="card-head"><h2>People who can sign in<span class="count">${people.length}</span></h2></div>
        <ul class="people">${rows}</ul></section>
      <section class="card"><div class="card-head"><h2>Recent activity</h2></div>
        ${activity ? `<div class="scrollbox"><ul class="timeline">${activity}</ul></div>` : '<p class="empty">Nothing yet.</p>'}</section>
      </div>
      <div class="col side">
      <section class="card"><div class="card-head"><h2>Add a person</h2></div>
        <p class="muted small" style="margin:0">You get a one-time link to send them on WhatsApp. They choose their own password.</p>
        <form method="post" action="${nav.base}/staff">${nav.hidden()}
          <label for="name">Name</label><input type="text" id="name" name="name" required maxlength="60" placeholder="e.g. Asha">
          <label for="phone">Mobile number</label><input type="tel" id="phone" name="phone" inputmode="tel" required placeholder="98000 11111">
          <label for="role">Role</label><select id="role" name="role"><option value="staff">Staff: dashboard and chats</option><option value="owner">Owner: also manages sign-ins</option></select>
          <p style="margin:16px 0 0"><button class="btn primary block">Add and get sign-in link</button></p>
        </form></section>
      </div></div>`, undefined, true)));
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
