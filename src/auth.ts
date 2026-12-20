// Staff accounts for the clinic dashboard: one login per person (owner or staff),
// passwords hashed with scrypt, sessions in the database, and an activity log.
import crypto from "node:crypto";
import type { Db } from "./db.js";

export type Role = "owner" | "staff";

export interface StaffUser {
  id: number;
  clinic_id: string;
  phone: string;
  name: string;
  role: Role;
  password_hash: string | null;
  setup_token_hash: string | null;
  setup_expires_at: number;
  active: number;
  created_at: number;
}

export interface ActivityRow {
  id: number;
  clinic_id: string;
  user_id: number | null;
  user_name: string | null;
  action: string;
  detail: string;
  created_at: number;
}

const HOUR = 60 * 60 * 1000;
export const SESSION_MS = 30 * 24 * HOUR; // staff stay signed in on their phone for 30 days of use
export const SETUP_LINK_MS = 72 * HOUR;
export const MIN_PASSWORD = 8;
export const RESET_CODE_MS = 10 * 60 * 1000; // a reset code works for 10 minutes
export const RESET_LINK_MS = 15 * 60 * 1000; // then the person has 15 minutes to choose a password
export const RESET_CODE_TRIES = 5;

// ---------- small helpers ----------

/** Digits only; a 10-digit Indian mobile number gets the 91 country code. */
export function normalizePhone(input: string): string {
  const digits = String(input ?? "").replace(/\D/g, "").replace(/^0+/, "");
  return digits.length === 10 ? `91${digits}` : digits;
}

export function randomToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function sha256(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex");
}

export function safeEqual(a: string, b: string): boolean {
  return crypto.timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));
}

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, SCRYPT);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const want = Buffer.from(hashHex, "hex");
  const got = crypto.scryptSync(password, Buffer.from(saltHex, "hex"), want.length, SCRYPT);
  return crypto.timingSafeEqual(got, want);
}

// Compared against when the phone number is unknown, so a wrong number takes as long as a wrong password.
const DUMMY_HASH = hashPassword(randomToken());

export function passwordProblem(password: string): string | null {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (password.length > 200) return "That password is too long.";
  if (/^(.)\1+$/.test(password) || /^(12345678|password|qwerty)/i.test(password)) return "That password is too easy to guess.";
  return null;
}

// ---------- staff accounts ----------

export function getStaff(db: Db, clinicId: string, id: number): StaffUser | undefined {
  return db.prepare("SELECT * FROM staff_users WHERE clinic_id = ? AND id = ?").get(clinicId, id) as StaffUser | undefined;
}

export function staffByPhone(db: Db, clinicId: string, phone: string): StaffUser | undefined {
  return db.prepare("SELECT * FROM staff_users WHERE clinic_id = ? AND phone = ?").get(clinicId, phone) as StaffUser | undefined;
}

export function listStaff(db: Db, clinicId: string): StaffUser[] {
  return db.prepare("SELECT * FROM staff_users WHERE clinic_id = ? AND active = 1 ORDER BY role = 'owner' DESC, name").all(clinicId) as StaffUser[];
}

/**
 * True once anyone at the clinic has set a password. From then on the shared dashboard
 * link stops working and links in WhatsApp alerts no longer carry the key.
 */
export function clinicUsesLogins(db: Db, clinicId: string): boolean {
  return !!db.prepare("SELECT 1 FROM staff_users WHERE clinic_id = ? AND active = 1 AND password_hash IS NOT NULL LIMIT 1").get(clinicId);
}

export type AddStaffResult = { ok: true; user: StaffUser; setupToken: string } | { ok: false; error: string };

/** Adds a person (or brings back a removed one) and returns a one-time link token to set their password. */
export function addStaff(
  db: Db, clinicId: string, input: { phone: string; name: string; role: Role }, now = Date.now(),
): AddStaffResult {
  const phone = normalizePhone(input.phone);
  const name = input.name.trim().slice(0, 60);
  if (!/^\d{10,15}$/.test(phone)) return { ok: false, error: "Enter a mobile number with country code, e.g. 91 98000 11111." };
  if (!name) return { ok: false, error: "Enter the person's name." };
  if (input.role !== "owner" && input.role !== "staff") return { ok: false, error: "Unknown role." };
  const existing = staffByPhone(db, clinicId, phone);
  if (existing?.active) return { ok: false, error: `${existing.name} already has a login with this number.` };
  if (existing) {
    db.prepare("UPDATE staff_users SET name = ?, role = ?, active = 1, password_hash = NULL WHERE id = ?").run(name, input.role, existing.id);
  } else {
    db.prepare("INSERT INTO staff_users (clinic_id, phone, name, role, created_at) VALUES (?, ?, ?, ?, ?)").run(clinicId, phone, name, input.role, now);
  }
  const user = staffByPhone(db, clinicId, phone)!;
  return { ok: true, user, setupToken: issueSetupLink(db, user, now) };
}

/**
 * New one-time link to set a password. The old password and every session stop working
 * at once, so this is also how an owner locks out a lost phone.
 */
export function issueSetupLink(db: Db, user: StaffUser, now = Date.now()): string {
  const token = randomToken();
  db.prepare("UPDATE staff_users SET setup_token_hash = ?, setup_expires_at = ?, password_hash = NULL WHERE id = ?")
    .run(sha256(token), now + SETUP_LINK_MS, user.id);
  endSessionsFor(db, user.id);
  return token;
}

export function staffBySetupToken(db: Db, clinicId: string, token: string, now = Date.now()): StaffUser | undefined {
  if (!token) return undefined;
  const u = db.prepare("SELECT * FROM staff_users WHERE clinic_id = ? AND setup_token_hash = ? AND active = 1")
    .get(clinicId, sha256(token)) as StaffUser | undefined;
  return u && u.setup_expires_at > now ? u : undefined;
}

// ---------- forgotten password ----------

/**
 * New 6-digit code for a staff member who forgot their password. Only the hash is kept,
 * and asking again replaces the old code. The password still works until a new one is set,
 * so a stranger typing someone's number can't lock them out.
 */
export function createResetCode(db: Db, user: StaffUser, now = Date.now()): string {
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  db.prepare(
    `INSERT INTO password_resets (user_id, clinic_id, code_hash, expires_at, attempts, created_at) VALUES (?, ?, ?, ?, 0, ?)
     ON CONFLICT (user_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0, created_at = excluded.created_at`,
  ).run(user.id, user.clinic_id, sha256(`${user.id}:${code}`), now + RESET_CODE_MS, now);
  return code;
}

export type ResetCheck = { ok: true; user: StaffUser; token: string } | { ok: false; reason: "wrong" | "expired" };

/**
 * Checks a reset code. Right: the code is used up and a short-lived link to choose a password
 * is returned. Wrong: counted; after 5 wrong tries the code stops working.
 */
export function useResetCode(db: Db, clinicId: string, phoneInput: string, code: string, now = Date.now()): ResetCheck {
  const user = staffByPhone(db, clinicId, normalizePhone(phoneInput));
  const row = user?.active
    ? db.prepare("SELECT * FROM password_resets WHERE user_id = ?").get(user.id) as { code_hash: string; expires_at: number; attempts: number } | undefined
    : undefined;
  if (!user || !row || row.expires_at <= now || row.attempts >= RESET_CODE_TRIES) return { ok: false, reason: "expired" };
  if (!safeEqual(sha256(`${user.id}:${String(code).replace(/\D/g, "")}`), row.code_hash)) {
    db.prepare("UPDATE password_resets SET attempts = attempts + 1 WHERE user_id = ?").run(user.id);
    return { ok: false, reason: row.attempts + 1 >= RESET_CODE_TRIES ? "expired" : "wrong" };
  }
  db.prepare("DELETE FROM password_resets WHERE user_id = ?").run(user.id);
  const token = randomToken();
  db.prepare("UPDATE staff_users SET setup_token_hash = ?, setup_expires_at = ? WHERE id = ?").run(sha256(token), now + RESET_LINK_MS, user.id);
  return { ok: true, user, token };
}

export function setPassword(db: Db, user: StaffUser, password: string): void {
  db.prepare("UPDATE staff_users SET password_hash = ?, setup_token_hash = NULL, setup_expires_at = 0 WHERE id = ?")
    .run(hashPassword(password), user.id);
  db.prepare("DELETE FROM password_resets WHERE user_id = ?").run(user.id);
  endSessionsFor(db, user.id); // a new password signs out every other phone
}

export function removeStaff(db: Db, clinicId: string, id: number): { ok: boolean; error?: string } {
  const u = getStaff(db, clinicId, id);
  if (!u?.active) return { ok: false, error: "No such login." };
  if (u.role === "owner") {
    const owners = (db.prepare("SELECT COUNT(*) AS n FROM staff_users WHERE clinic_id = ? AND role = 'owner' AND active = 1").get(clinicId) as { n: number }).n;
    if (owners <= 1) return { ok: false, error: "This is the only owner. Add another owner first." };
  }
  db.prepare("UPDATE staff_users SET active = 0, password_hash = NULL, setup_token_hash = NULL WHERE id = ?").run(id);
  endSessionsFor(db, id);
  return { ok: true };
}

export function checkLogin(db: Db, clinicId: string, phoneInput: string, password: string): StaffUser | undefined {
  const u = staffByPhone(db, clinicId, normalizePhone(phoneInput));
  const ok = verifyPassword(password, u?.active && u.password_hash ? u.password_hash : DUMMY_HASH);
  return ok && u?.active && u.password_hash ? u : undefined;
}

// ---------- sessions ----------

export function startSession(db: Db, user: StaffUser, now = Date.now()): { token: string; csrf: string } {
  const token = randomToken();
  const csrf = randomToken();
  db.prepare("DELETE FROM staff_sessions WHERE expires_at < ?").run(now);
  db.prepare("INSERT INTO staff_sessions (token_hash, user_id, clinic_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(sha256(token), user.id, user.clinic_id, csrf, now, now + SESSION_MS);
  return { token, csrf };
}

/** The signed-in person for this cookie, or undefined. Each use extends the session. */
export function sessionUser(db: Db, clinicId: string, token: string, now = Date.now()): { user: StaffUser; csrf: string } | undefined {
  if (!token) return undefined;
  const row = db.prepare(
    `SELECT s.csrf, s.expires_at, u.* FROM staff_sessions s JOIN staff_users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.clinic_id = ?`,
  ).get(sha256(token), clinicId) as (StaffUser & { csrf: string; expires_at: number }) | undefined;
  if (!row || row.expires_at < now || !row.active || !row.password_hash) return undefined;
  db.prepare("UPDATE staff_sessions SET expires_at = ? WHERE token_hash = ?").run(now + SESSION_MS, sha256(token));
  const { csrf, expires_at: _e, ...user } = row;
  return { user, csrf };
}

export function endSession(db: Db, token: string): void {
  db.prepare("DELETE FROM staff_sessions WHERE token_hash = ?").run(sha256(token));
}

export function endSessionsFor(db: Db, userId: number): void {
  db.prepare("DELETE FROM staff_sessions WHERE user_id = ?").run(userId);
}

// ---------- activity log ----------

export function logActivity(db: Db, clinicId: string, userId: number | null, action: string, detail = "", now = Date.now()): void {
  db.prepare("INSERT INTO activity (clinic_id, user_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(clinicId, userId, action, detail.slice(0, 300), now);
}

export function recentActivity(db: Db, clinicId: string, limit = 50): ActivityRow[] {
  return db.prepare(
    `SELECT a.*, u.name AS user_name FROM activity a LEFT JOIN staff_users u ON u.id = a.user_id
     WHERE a.clinic_id = ? ORDER BY a.id DESC LIMIT ?`,
  ).all(clinicId, limit) as ActivityRow[];
}

// ---------- wrong-password limits ----------

/** Counts failed sign-ins per phone number and per IP address, in memory. */
export class LoginLimiter {
  private fails = new Map<string, number[]>();
  constructor(private perPhone = 5, private perIp = 20, private windowMs = 15 * 60 * 1000) {}

  private recent(key: string, now: number): number[] {
    const list = (this.fails.get(key) ?? []).filter((t) => t > now - this.windowMs);
    if (list.length) this.fails.set(key, list); else this.fails.delete(key);
    return list;
  }

  blocked(clinicId: string, phone: string, ip: string, now = Date.now()): boolean {
    return this.recent(`p:${clinicId}:${phone}`, now).length >= this.perPhone || this.recent(`ip:${ip}`, now).length >= this.perIp;
  }

  fail(clinicId: string, phone: string, ip: string, now = Date.now()): void {
    for (const key of [`p:${clinicId}:${phone}`, `ip:${ip}`]) this.fails.set(key, [...this.recent(key, now), now]);
    if (this.fails.size > 10_000) this.fails.clear(); // never grow without bound
  }

  succeed(clinicId: string, phone: string): void {
    this.fails.delete(`p:${clinicId}:${phone}`);
  }
}
