// Delete everything stored about one patient at one clinic, for a data deletion request.
// Usage: npm run delete-patient -- <clinic-id> <whatsapp number, e.g. 919800000000> [--yes]
// Without --yes it only shows what would be deleted.
import { config } from "../src/config.js";
import { deletePatientData, getPatient, openDb } from "../src/db.js";

const [clinicId, rawNumber] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const yes = process.argv.includes("--yes");
const waId = String(rawNumber ?? "").replace(/\D/g, "");
if (!clinicId || waId.length < 10) {
  console.error("Usage: npm run delete-patient -- <clinic-id> <whatsapp number with country code> [--yes]");
  process.exit(1);
}

const db = openDb(config.databasePath);
const patient = getPatient(db, clinicId, waId);
const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE clinic_id = ? AND wa_id = ?`).get(clinicId, waId) as { n: number }).n;
const found = { queued: count("inbox") + count("notifications"), messages: count("messages"), appointments: count("appointments") };
if (!patient && !found.queued && !found.messages && !found.appointments) {
  console.log(`Nothing stored for +${waId} at ${clinicId}.`);
  process.exit(0);
}
console.log(`${patient?.name ?? "Unnamed patient"} (+${waId}) at ${clinicId}: ${found.messages} messages, ${found.appointments} appointments, ${found.queued} recovery records.`);
if (!yes) {
  console.log("Nothing deleted yet. Run again with --yes to delete it all.");
  process.exit(0);
}
const removed = deletePatientData(db, clinicId, waId);
console.log("Deleted:", Object.entries(removed).filter(([, n]) => n > 0).map(([t, n]) => `${n} ${t}`).join(", ") || "nothing");
console.log(`Backups still hold it for up to ${config.backupKeep} days, then it is gone.`);
