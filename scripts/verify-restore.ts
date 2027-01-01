import { config } from "../src/config.js";
import { verifyRestore } from "../src/verify-restore.js";

const [backup, source = config.databasePath] = process.argv.slice(2);
if (!backup) {
  console.error("Usage: npm run verify-restore -- <backup file> [source database]");
  process.exit(1);
}
try {
  const result = verifyRestore(source, backup, config.backupEncryptionKey);
  console.log(`Restore matches all ${result.tables} tables, ${result.clinics} clinic(s), ${result.appointments} appointment(s). Temporary copy removed.`);
} catch (err) {
  console.error("Restore verification failed.", (err as Error).message);
  process.exitCode = 1;
}
