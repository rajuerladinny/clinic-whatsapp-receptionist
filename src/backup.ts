// Nightly database backups. A consistent copy is taken while the app runs (SQLite online backup),
// compressed, and kept on the server's disk (last few days). If off-site storage is set up, the copy
// is also encrypted (AES-256-GCM) and uploaded, so patient data never leaves the server unencrypted
// and a lost disk does not lose the clinics' data.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import Database from "better-sqlite3";
import type { Db } from "./db.js";
import { type S3Target, putObject } from "./s3.js";

const MAGIC = Buffer.from("CWRBAK1"); // file format marker for encrypted backups

export interface BackupConfig {
  /** Folder for local copies (on the same disk as the database). */
  dir: string;
  /** How many local copies to keep. */
  keep: number;
  /** Off-site storage; undefined means local copies only. */
  s3?: S3Target & { prefix: string };
  /** 32-byte key (64 hex characters). Required for off-site upload. */
  encryptionKey?: string;
}

export interface BackupResult {
  file: string;
  bytes: number;
  uploaded?: string;
}

/** Problems that make a backup config unusable (empty means fine). */
export function backupConfigProblems(cfg: BackupConfig): string[] {
  const out: string[] = [];
  if (cfg.s3) {
    if (!cfg.encryptionKey) out.push("BACKUP_ENCRYPTION_KEY is required to upload backups (they hold patient data).");
    if (!/^https:\/\//.test(cfg.s3.url)) out.push("BACKUP_S3_URL must start with https://.");
  }
  if (cfg.encryptionKey && !/^[0-9a-f]{64}$/i.test(cfg.encryptionKey)) {
    out.push("BACKUP_ENCRYPTION_KEY must be 64 hex characters (openssl rand -hex 32).");
  }
  return out;
}

export function encryptBackup(data: Buffer, keyHex: string): Buffer {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([MAGIC, iv, body, cipher.getAuthTag()]);
}

export function decryptBackup(data: Buffer, keyHex: string): Buffer {
  if (!data.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Not an encrypted backup file");
  const iv = data.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = data.subarray(data.length - 16);
  const body = data.subarray(MAGIC.length + 12, data.length - 16);
  const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new Error("Could not decrypt: wrong BACKUP_ENCRYPTION_KEY, or the file is damaged");
  }
}

/** Takes one backup now. Throws if the local copy fails; an upload failure is thrown after the local copy is saved. */
export async function runBackup(db: Db, cfg: BackupConfig, now = new Date(), opts: { fetch?: typeof fetch } = {}): Promise<BackupResult> {
  const problems = backupConfigProblems(cfg);
  if (problems.length) throw new Error(problems.join(" "));
  fs.mkdirSync(cfg.dir, { recursive: true });
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z"); // 20261220T213000Z
  const tmp = path.join(cfg.dir, `.snapshot-${stamp}.db`);
  try {
    await db.backup(tmp);
    // The copy inherits the live database's WAL mode. Switching it to a plain journal folds any
    // pages still in its -wal file into the main file, so the one file below is complete.
    const snap = new Database(tmp);
    snap.pragma("journal_mode = DELETE");
    snap.close();
    checkDatabase(tmp);
    const gz = zlib.gzipSync(fs.readFileSync(tmp), { level: 9 });
    const file = path.join(cfg.dir, `receptionist-${stamp}.db.gz`);
    fs.writeFileSync(file, gz, { mode: 0o600 });
    pruneLocal(cfg.dir, cfg.keep);
    const result: BackupResult = { file, bytes: gz.length };
    if (cfg.s3) {
      const key = `${cfg.s3.prefix.replace(/^\/|\/$/g, "")}${cfg.s3.prefix ? "/" : ""}receptionist-${stamp}.db.gz.enc`;
      await putObject(cfg.s3, key, encryptBackup(gz, cfg.encryptionKey!), { fetch: opts.fetch, now });
      result.uploaded = key;
    }
    return result;
  } finally {
    for (const f of [tmp, `${tmp}-wal`, `${tmp}-shm`, `${tmp}-journal`]) fs.rmSync(f, { force: true });
  }
}

/** Opens a database file read-only and checks it is a healthy receptionist database. */
export function checkDatabase(file: string): { clinics: number; appointments: number } {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const ok = (db.pragma("integrity_check", { simple: true }) as string);
    if (ok !== "ok") throw new Error(`Database check failed: ${ok}`);
    const count = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    return { clinics: count("clinics"), appointments: count("appointments") };
  } finally {
    db.close();
  }
}

/** Turns a backup file (.db.gz, or .db.gz.enc with the key) back into a database file at `to`. */
export function restoreBackup(file: string, to: string, keyHex?: string): { clinics: number; appointments: number } {
  let data: Buffer = fs.readFileSync(file);
  if (data.subarray(0, MAGIC.length).equals(MAGIC)) {
    if (!keyHex) throw new Error("This backup is encrypted: set BACKUP_ENCRYPTION_KEY");
    data = decryptBackup(data, keyHex);
  }
  if (data[0] === 0x1f && data[1] === 0x8b) data = Buffer.from(zlib.gunzipSync(data));
  if (["", "-wal", "-shm", "-journal"].some(suffix => fs.existsSync(to + suffix))) {
    throw new Error(`${to} or a SQLite sidecar already exists; choose another file name`);
  }
  fs.mkdirSync(path.dirname(path.resolve(to)), { recursive: true });
  fs.writeFileSync(to, data, { mode: 0o600, flag: "wx" });
  try {
    return checkDatabase(to);
  } catch (err) {
    fs.rmSync(to, { force: true });
    throw err;
  }
}

function pruneLocal(dir: string, keep: number) {
  const files = fs.readdirSync(dir).filter((f) => /^receptionist-\d{8}T\d{6}Z\.db\.gz$/.test(f)).sort();
  for (const f of files.slice(0, Math.max(0, files.length - keep))) fs.rmSync(path.join(dir, f), { force: true });
}

/** Backup settings from the environment (see src/config.ts). */
export function backupConfigFrom(c: {
  databasePath: string; backupDir: string; backupKeep: number; backupS3Url: string; backupS3Region: string;
  backupS3AccessKeyId: string; backupS3SecretAccessKey: string; backupS3Prefix: string; backupEncryptionKey: string;
}): BackupConfig {
  return {
    dir: c.backupDir || path.join(path.dirname(path.resolve(c.databasePath)), "backups"),
    keep: Math.max(1, c.backupKeep || 7),
    s3: c.backupS3Url
      ? { url: c.backupS3Url, region: c.backupS3Region || "auto", accessKeyId: c.backupS3AccessKeyId, secretAccessKey: c.backupS3SecretAccessKey, prefix: c.backupS3Prefix }
      : undefined,
    encryptionKey: c.backupEncryptionKey || undefined,
  };
}

// ---------- schedule and status ----------

export interface BackupStatus { at: number; ok: boolean; detail: string }
let lastStatus: BackupStatus | undefined;
export const lastBackupStatus = () => lastStatus;

/** Marker so the nightly backup runs once a day, even across restarts. */
function claimDay(db: Db, day: string): boolean {
  db.exec("CREATE TABLE IF NOT EXISTS backups_run (day TEXT PRIMARY KEY, at INTEGER NOT NULL)");
  return db.prepare("INSERT OR IGNORE INTO backups_run (day, at) VALUES (?, ?)").run(day, Date.now()).changes === 1;
}

/** Called every minute: runs the day's backup once the backup hour has come. Never throws. */
export async function runBackupIfDue(
  db: Db, cfg: BackupConfig, opts: { hour: number; timezone: string; now?: number; fetch?: typeof fetch; log?: (m: string, e?: unknown) => void },
): Promise<BackupStatus | undefined> {
  const now = opts.now ?? Date.now();
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: opts.timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(now));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  if (Number(get("hour")) < opts.hour) return undefined;
  if (!claimDay(db, `${get("year")}-${get("month")}-${get("day")}`)) return undefined;
  try {
    const r = await runBackup(db, cfg, new Date(now), { fetch: opts.fetch });
    lastStatus = { at: now, ok: true, detail: `${path.basename(r.file)} (${Math.round(r.bytes / 1024)} KB)${r.uploaded ? ", uploaded" : ", local only"}` };
  } catch (err) {
    lastStatus = { at: now, ok: false, detail: (err as Error).message.slice(0, 300) };
    opts.log?.("Backup failed", err);
  }
  return lastStatus;
}
