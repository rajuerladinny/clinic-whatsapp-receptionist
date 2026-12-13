// Usage: npm run add-clinic -- clinics/my-clinic.json
// Adds a clinic, or updates it if the id already exists. Prints the dashboard link.
import fs from "node:fs";
import { ClinicProfile } from "../src/clinic.js";
import { config } from "../src/config.js";
import { openDb, upsertClinic } from "../src/db.js";

const file = process.argv[2];
if (!file) {
  console.error("Usage: npm run add-clinic -- clinics/my-clinic.json");
  process.exit(1);
}
const parsed = ClinicProfile.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
if (!parsed.success) {
  console.error("The clinic file has problems:");
  for (const issue of parsed.error.issues) console.error(`  - ${issue.path.join(".")}: ${issue.message}`);
  process.exit(1);
}
const db = openDb(config.databasePath);
upsertClinic(db, parsed.data);
console.log(`Saved clinic "${parsed.data.name}" (${parsed.data.id}).`);
console.log(`Dashboard: ${config.publicBaseUrl}/dashboard/${parsed.data.id}?k=${parsed.data.dashboardKey}`);
if (config.demoMode) console.log(`Demo chat: ${config.publicBaseUrl}/demo/${parsed.data.id}`);
