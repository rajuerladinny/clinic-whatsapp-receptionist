import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { restoreBackup } from "./backup.js";

/**
 * Compare with a quiescent source. Open without migrations, restore in a private
 * temporary directory and report counts only. Never start a server on the copy.
 */
export function verifyRestore(source: string, backup: string, key?: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "receptionist-verify-"));
  const copy = path.join(dir, "restored.db");
  try {
    const counts = restoreBackup(backup, copy, key);
    const db = new Database(source, { readonly: true, fileMustExist: true });
    try {
      db.pragma("temp_store = MEMORY");
      db.prepare("ATTACH DATABASE ? AS restored").run(copy);
      return db.transaction(() => {
        const differs = (query: string) => {
          const left = query.replace("@db", "main");
          const right = query.replace("@db", "restored");
          return db.prepare(`${left} EXCEPT ${right} LIMIT 1`).get() ||
                 db.prepare(`${right} EXCEPT ${left} LIMIT 1`).get();
        };
        if (differs("SELECT type, name, tbl_name, sql FROM @db.sqlite_schema WHERE name NOT LIKE 'sqlite_%'")) {
          throw new Error("Restored schema differs from the source.");
        }
        const tables = db.prepare("SELECT name FROM main.sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
          .all() as { name: string }[];
        // Every application table has a primary key. Compare all columns, including staff and reminder state.
        for (const { name } of tables) {
          const quoted = '"' + name.replaceAll('"', '""') + '"';
          if (differs(`SELECT * FROM @db.${quoted}`)) {
            throw new Error("Restored data differs from the source. Check for later changes, including deletions.");
          }
        }
        return { ...counts, tables: tables.length };
      })();
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
