// Turns a backup file back into a database file, after checking it is healthy:
//   npm run restore-backup -- <backup file> [new database file]
// Works with local copies (.db.gz) and downloaded off-site copies (.db.gz.enc, which need
// BACKUP_ENCRYPTION_KEY). It never overwrites a file; switching the server over is a separate,
// deliberate step (docs/GO-LIVE.md).
import { restoreBackup } from "../src/backup.js";
import { config } from "../src/config.js";

const [file, to = "./data/restored.db"] = process.argv.slice(2);
if (!file) {
  console.error("Usage: npm run restore-backup -- <backup file> [new database file]");
  process.exit(1);
}
try {
  const r = restoreBackup(file, to, config.backupEncryptionKey || undefined);
  console.log(`Restored to ${to}: database check passed, ${r.clinics} clinic(s), ${r.appointments} appointment(s).`);
  console.log(`To use it: stop the server, keep the current database file aside, move ${to} into its place (DATABASE_PATH), and start the server.`);
} catch (err) {
  console.error(`Restore failed: ${(err as Error).message}`);
  process.exitCode = 1;
}
