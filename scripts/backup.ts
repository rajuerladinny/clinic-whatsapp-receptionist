// Takes a backup now: `npm run backup`. Same as the nightly one (local copy, plus the encrypted
// off-site copy when BACKUP_S3_URL is set). Safe to run while the server is running.
import { backupConfigFrom, runBackup } from "../src/backup.js";
import { config } from "../src/config.js";
import Database from "better-sqlite3";

const db = new Database(config.databasePath, { readonly: true, fileMustExist: true });
try {
  const r = await runBackup(db, backupConfigFrom(config));
  console.log(`Saved ${r.file} (${Math.round(r.bytes / 1024)} KB)`);
  console.log(r.uploaded ? `Uploaded (encrypted) as ${r.uploaded}` : "No off-site copy: BACKUP_S3_URL is not set.");
} catch (err) {
  console.error(`Backup failed: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  db.close();
}
