import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { openDb } from "./db.js";

/**
 * A standby process must not even migrate the real database. For an active process,
 * keep a write lock on a separate empty SQLite file for the lifetime of the server.
 * The OS releases it on exit. Independent hosts still require a coordinated cutover.
 */
export function openHost(file: string, standby: boolean) {
  let lock: Database.Database | undefined;
  if (!standby && file !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    const target = fs.existsSync(file) ? fs.realpathSync(file) : path.resolve(file);
    try {
      lock = new Database(target + ".scheduler.lock", { timeout: 0 });
      lock.exec("BEGIN IMMEDIATE");
    } catch (cause) {
      lock?.close();
      throw new Error("Cannot reserve the scheduler. Check for another active process or missing disk permissions.", { cause });
    }
  }
  try {
    const db = openDb(standby ? ":memory:" : file);
    return { db, close() { db.close(); lock?.close(); } };
  } catch (err) {
    lock?.close();
    throw err;
  }
}
