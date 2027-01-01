import { verifyRestore } from "../src/verify-restore.js";
import { deletePatientData } from "../src/db.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type BackupConfig, backupConfigFrom, backupConfigProblems, checkDatabase, decryptBackup, encryptBackup,
  restoreBackup, runBackup, runBackupIfDue,
} from "../src/backup.js";
import { insertAppointment, openDb, upsertClinic } from "../src/db.js";
import { checkServer, checkSettings } from "../src/preflight.js";
import { encodePath, signS3 } from "../src/s3.js";
import { exampleClinic } from "./helpers.js";

const KEY = "0f".repeat(32);
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "backup-test-"));
  dirs.push(d);
  return d;
}
/** A real database file with one clinic and one appointment. */
function liveDb(dir: string) {
  const db = openDb(path.join(dir, "receptionist.db"));
  const clinic = exampleClinic();
  upsertClinic(db, clinic);
  insertAppointment(db, { clinic_id: clinic.id, wa_id: "919811111111", patient_name: "Amit", date: "2026-12-17", time: "10:00", start_at: 1, reason: "" }, 1);
  return db;
}
type Call = { url: string; init: RequestInit };
function fakeStorage(status = 200) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(status === 200 ? "" : "<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>", { status });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("taking backups", () => {
  it("saves a compressed copy that restores to a healthy database, keeping only the newest copies", async () => {
    const dir = tmp();
    const db = liveDb(dir);
    const cfg: BackupConfig = { dir: path.join(dir, "backups"), keep: 2 };
    const r1 = await runBackup(db, cfg, new Date("2026-12-18T21:30:00Z"));
    await runBackup(db, cfg, new Date("2026-12-19T21:30:00Z"));
    const r3 = await runBackup(db, cfg, new Date("2026-12-20T21:30:00Z"));
    expect(path.basename(r3.file)).toBe("receptionist-20261220T213000Z.db.gz");
    expect(r3.uploaded).toBeUndefined();
    const files = fs.readdirSync(cfg.dir);
    expect(files.sort()).toEqual(["receptionist-20261219T213000Z.db.gz", "receptionist-20261220T213000Z.db.gz"]);
    expect(fs.existsSync(r1.file)).toBe(false);
    expect(fs.statSync(r3.file).mode & 0o077).toBe(0); // only the server's user can read it

    const restored = path.join(dir, "restored.db");
    expect(restoreBackup(r3.file, restored)).toEqual({ clinics: 1, appointments: 1 });
    expect(() => restoreBackup(r3.file, restored)).toThrow("already exists");
    db.close();
  });

  it("encrypts and uploads the off-site copy, and that copy restores with the key", async () => {
    const dir = tmp();
    const db = liveDb(dir);
    const storage = fakeStorage();
    const cfg: BackupConfig = {
      dir: path.join(dir, "backups"), keep: 7, encryptionKey: KEY,
      s3: { url: "https://acct.r2.cloudflarestorage.com/clinic-backups", region: "auto", accessKeyId: "AKID", secretAccessKey: "SECRET", prefix: "receptionist" },
    };
    const r = await runBackup(db, cfg, new Date("2026-12-20T21:30:00Z"), { fetch: storage.f });
    expect(r.uploaded).toBe("receptionist/receptionist-20261220T213000Z.db.gz.enc");
    const call = storage.calls[0];
    expect(call.url).toBe("https://acct.r2.cloudflarestorage.com/clinic-backups/receptionist/receptionist-20261220T213000Z.db.gz.enc");
    expect(call.init.method).toBe("PUT");
    const headers = call.init.headers as Record<string, string>;
    expect(headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKID\/20261220\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    const uploaded = Buffer.from(call.init.body as Uint8Array);
    // The upload is not readable without the key: no gzip header, no SQLite text.
    expect(uploaded.includes(Buffer.from("SQLite format"))).toBe(false);
    expect(uploaded.subarray(0, 7).toString()).toBe("CWRBAK1");
    const encFile = path.join(dir, "download.db.gz.enc");
    fs.writeFileSync(encFile, uploaded);
    expect(() => restoreBackup(encFile, path.join(dir, "a.db"))).toThrow("encrypted");
    expect(() => restoreBackup(encFile, path.join(dir, "b.db"), "1e".repeat(32))).toThrow("wrong BACKUP_ENCRYPTION_KEY");
    expect(restoreBackup(encFile, path.join(dir, "c.db"), KEY)).toEqual({ clinics: 1, appointments: 1 });
    expect(verifyRestore(db.name, encFile, KEY)).toMatchObject({ clinics: 1, appointments: 1 });
    db.close();
  });

  it("keeps the local copy and reports the error when the upload is refused", async () => {
    const dir = tmp();
    const db = liveDb(dir);
    const cfg: BackupConfig = {
      dir: path.join(dir, "backups"), keep: 7, encryptionKey: KEY,
      s3: { url: "https://acct.r2.cloudflarestorage.com/b", region: "auto", accessKeyId: "AKID", secretAccessKey: "bad", prefix: "" },
    };
    await expect(runBackup(db, cfg, new Date(), { fetch: fakeStorage(403).f })).rejects.toThrow("Upload failed (403 AccessDenied)");
    expect(fs.readdirSync(cfg.dir).filter((f) => f.endsWith(".db.gz"))).toHaveLength(1);
    expect(fs.readdirSync(cfg.dir).some((f) => f.startsWith(".snapshot"))).toBe(false);
    db.close();
  });

  it("never uploads without an encryption key", async () => {
    const cfg: BackupConfig = { dir: "x", keep: 7, s3: { url: "https://a/b", region: "auto", accessKeyId: "a", secretAccessKey: "b", prefix: "" } };
    expect(backupConfigProblems(cfg).join(" ")).toContain("BACKUP_ENCRYPTION_KEY is required");
    expect(backupConfigProblems({ ...cfg, encryptionKey: "short" }).join(" ")).toContain("64 hex characters");
    const dir = tmp();
    const db = liveDb(dir);
    const storage = fakeStorage();
    await expect(runBackup(db, { ...cfg, dir: path.join(dir, "b") }, new Date(), { fetch: storage.f })).rejects.toThrow("required");
    expect(storage.calls).toHaveLength(0);
    db.close();
  });

  it("refuses to restore a damaged file", () => {
    const dir = tmp();
    const bad = path.join(dir, "bad.db.gz");
    fs.writeFileSync(bad, Buffer.from("not a database at all, just text"));
    expect(() => restoreBackup(bad, path.join(dir, "x.db"))).toThrow();
    expect(fs.existsSync(path.join(dir, "x.db"))).toBe(false);
    expect(() => checkDatabase(path.join(dir, "missing.db"))).toThrow();
  });

  it("encryption round-trips and detects tampering", () => {
    const enc = encryptBackup(Buffer.from("hello"), KEY);
    expect(decryptBackup(enc, KEY).toString()).toBe("hello");
    enc[enc.length - 20] ^= 1;
    expect(() => decryptBackup(enc, KEY)).toThrow("damaged");
  });
});

describe("nightly schedule", () => {
  it("runs once a day after the backup hour (clinic time), and records the result", async () => {
    const dir = tmp();
    const db = liveDb(dir);
    const cfg: BackupConfig = { dir: path.join(dir, "backups"), keep: 7 };
    const opts = { hour: 3, timezone: "Asia/Kolkata" };
    // 02:59 IST on 21 Dec is 21:29 UTC on 20 Dec.
    expect(await runBackupIfDue(db, cfg, { ...opts, now: Date.parse("2026-12-20T21:29:00Z") })).toBeUndefined();
    const first = await runBackupIfDue(db, cfg, { ...opts, now: Date.parse("2026-12-20T21:30:00Z") });
    expect(first).toMatchObject({ ok: true });
    expect(first!.detail).toContain("local only");
    expect(await runBackupIfDue(db, cfg, { ...opts, now: Date.parse("2026-12-20T23:00:00Z") })).toBeUndefined();
    expect(await runBackupIfDue(db, cfg, { ...opts, now: Date.parse("2026-12-21T21:31:00Z") })).toMatchObject({ ok: true });
    expect(fs.readdirSync(cfg.dir)).toHaveLength(2);
    db.close();
  });

  it("records a failure instead of throwing", async () => {
    const dir = tmp();
    const db = liveDb(dir);
    const logs: string[] = [];
    const r = await runBackupIfDue(db, { dir: path.join(dir, "b"), keep: 7, s3: { url: "https://a/b", region: "auto", accessKeyId: "a", secretAccessKey: "b", prefix: "" } },
      { hour: 0, timezone: "Asia/Kolkata", now: Date.now(), log: (m) => logs.push(m) });
    expect(r).toMatchObject({ ok: false });
    expect(logs).toEqual(["Backup failed"]);
    db.close();
  });

  it("puts local copies next to the database unless BACKUP_DIR is set", () => {
    const base = { databasePath: "/var/data/receptionist.db", backupDir: "", backupKeep: 7, backupS3Url: "", backupS3Region: "auto", backupS3AccessKeyId: "", backupS3SecretAccessKey: "", backupS3Prefix: "receptionist", backupEncryptionKey: "" };
    expect(backupConfigFrom(base)).toMatchObject({ dir: "/var/data/backups", keep: 7, s3: undefined });
    expect(backupConfigFrom({ ...base, backupS3Url: "https://x/y", backupEncryptionKey: KEY }).s3).toMatchObject({ url: "https://x/y", prefix: "receptionist" });
  });
});

describe("S3 request signing", () => {
  it("matches AWS's published Signature Version 4 example (GET Object)", () => {
    const h = signS3({
      method: "GET", url: "https://examplebucket.s3.amazonaws.com/test.txt", headers: { range: "bytes=0-9" },
      payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", region: "us-east-1",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", now: new Date("2013-05-24T00:00:00Z"),
    });
    expect(h.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
      "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });

  it("encodes object keys the way S3 expects", () => {
    expect(encodePath("a b/c(1)!.txt")).toBe("a%20b/c%281%29%21.txt");
  });
});

describe("preflight", () => {
  const env = { publicBaseUrl: "https://x.onrender.com", whatsappToken: "t", whatsappAppSecret: "s", whatsappVerifyToken: "v-long", anthropicApiKey: "k", whatsappApiBase: "", aiModel: "", demoMode: false };
  const find = (e: Parameters<typeof checkSettings>[0]) => checkSettings(e, exampleClinic()).find((x) => x.name === "Backups")!;

  it("warns with local copies only, fails on a bad key, passes when off-site is set up", () => {
    expect(find(env).level).toBe("warn");
    expect(find({ ...env, backupS3Url: "https://a.r2.cloudflarestorage.com/b", backupEncryptionKey: "nope" }).level).toBe("fail");
    expect(find({ ...env, backupS3Url: "https://a.r2.cloudflarestorage.com/b", backupEncryptionKey: KEY }).level).toBe("fail");
    const ok = find({ ...env, backupS3Url: "https://a.r2.cloudflarestorage.com/b", backupEncryptionKey: KEY, backupS3AccessKeyId: "a", backupS3SecretAccessKey: "b" });
    expect(ok).toMatchObject({ level: "ok", detail: "nightly, encrypted, to a.r2.cloudflarestorage.com" });
  });

  it("reads the last backup's result from the live server", async () => {
    const health = (backup: unknown) => ({
      fetch: (async (url: string) => url.endsWith("/health")
        ? new Response(JSON.stringify({ ok: true, whatsapp: "live", backup }))
        : new Response("", { status: 403 })) as unknown as typeof fetch,
      checkModel: async () => {},
    });
    const last = async (b: unknown) => (await checkServer(health(b), { ...env, whatsappVerifyToken: "v" })).find((x) => x.name === "Last backup");
    expect(await last({ ok: true, at: "2026-12-20T21:30:00.000Z" })).toMatchObject({ level: "ok" });
    expect(await last({ ok: false, at: "2026-12-20T21:30:00.000Z" })).toMatchObject({ level: "fail" });
    expect(await last("none since start")).toMatchObject({ level: "ok" });
  });
});

describe("isolated restore rehearsal", () => {
  it("checks actual rows, detects changes with equal counts and detects deleted records", async () => {
    const dir = tmp();
    const db = liveDb(dir);
    const source = db.name;
    const cfg = { dir: path.join(dir, "backups"), keep: 3 };
    const initial = await runBackup(db, cfg, new Date("2026-12-19T01:00:00Z"));
    const before = fs.readdirSync(dir).sort();
    expect(verifyRestore(source, initial.file)).toMatchObject({ clinics: 1, appointments: 1 });
    expect(fs.readdirSync(dir).sort()).toEqual(before);
    db.exec("UPDATE appointments SET status='confirmed'");
    expect(() => verifyRestore(source, initial.file)).toThrow("differs");
    deletePatientData(db, "smile-dental-demo", "919811111111");
    expect(() => verifyRestore(source, initial.file)).toThrow("differs");
    const latest = await runBackup(db, cfg, new Date("2026-12-19T02:00:00Z"));
    expect(verifyRestore(source, latest.file).appointments).toBe(0);
    expect(checkDatabase(source).appointments).toBe(0);
    db.close();
  });

  it("reapplies a fictional deletion to an older isolated restore before using it", async () => {
    const dir = tmp();
    const source = liveDb(dir);
    const old = await runBackup(source, { dir: path.join(dir, "copies"), keep: 2 });
    const erase = (db: typeof source) => deletePatientData(db, "smile-dental-demo", "919811111111");
    expect(erase(source).appointments).toBe(1);
    const isolated = path.join(dir, "isolated.db");
    expect(restoreBackup(old.file, isolated).appointments).toBe(1);
    const copy = openDb(isolated);
    expect(erase(copy).appointments).toBe(1);
    expect(erase(copy).appointments).toBe(0);
    const clean = await runBackup(copy, { dir: path.join(dir, "clean"), keep: 1 });
    expect(verifyRestore(source.name, clean.file)).toMatchObject({ appointments: 0, clinics: 1 });
    copy.close();
    source.close();
  });

  it("refuses a restore path with a leftover SQLite journal", async () => {
    const dir = tmp();
    const db = liveDb(dir);
    const backup = await runBackup(db, { dir, keep: 1 });
    const to = path.join(dir, "unused.db");
    fs.writeFileSync(to + "-wal", "existing");
    expect(() => restoreBackup(backup.file, to)).toThrow("sidecar");
    expect(fs.existsSync(to)).toBe(false);
    expect(fs.readFileSync(to + "-wal", "utf8")).toBe("existing");
    db.close();
  });
});
