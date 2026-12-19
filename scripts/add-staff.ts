// Usage: npm run add-staff -- <clinic-id> <mobile> "<name>" [--owner]
//        npm run add-staff -- <clinic-id> <mobile> --new-link
// Creates a dashboard sign-in and prints a one-time link (valid 3 days) where the person
// chooses their password. Use it for the clinic's first owner; owners add the rest of the
// staff from the dashboard. --new-link replaces a lost password for an existing sign-in.
import { addStaff, issueSetupLink, normalizePhone, staffByPhone } from "../src/auth.js";
import { config } from "../src/config.js";
import { clinicById, openDb } from "../src/db.js";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const [clinicId, phone, name] = args.filter((a) => !a.startsWith("--"));
if (!clinicId || !phone || (!name && !flags.has("--new-link"))) {
  console.error('Usage: npm run add-staff -- <clinic-id> <mobile> "<name>" [--owner]\n       npm run add-staff -- <clinic-id> <mobile> --new-link');
  process.exit(1);
}
const db = openDb(config.databasePath);
const clinic = clinicById(db, clinicId);
if (!clinic) {
  console.error(`No clinic "${clinicId}". Run npm run add-clinic first.`);
  process.exit(1);
}

let token: string;
let who: string;
if (flags.has("--new-link")) {
  const user = staffByPhone(db, clinic.id, normalizePhone(phone));
  if (!user?.active) {
    console.error(`No sign-in for ${phone} at ${clinic.name}.`);
    process.exit(1);
  }
  token = issueSetupLink(db, user);
  who = `${user.name} (+${user.phone}); their old password and sign-ins no longer work`;
} else {
  const result = addStaff(db, clinic.id, { phone, name, role: flags.has("--owner") ? "owner" : "staff" });
  if (!result.ok) {
    console.error(result.error);
    process.exit(1);
  }
  token = result.setupToken;
  who = `${result.user.name} (+${result.user.phone}) as ${result.user.role}`;
}
console.log(`Sign-in link for ${who}.`);
console.log("Send it only to that person. It works once, within 3 days:");
console.log(`${config.publicBaseUrl}/dashboard/${clinic.id}/setup/${token}`);
