// Usage: npm run preflight -- <clinic-id | clinics/file.json> [--send-test=919800000000]
// Checks everything a live pilot needs (see docs/GO-LIVE.md). Exits 1 if any check fails.
// --send-test sends one staff_alert template to that number: the only check that sends.
import fs from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { ClinicProfile } from "../src/clinic.js";
import { config } from "../src/config.js";
import { clinicUsesLogins, listStaff } from "../src/auth.js";
import { clinicById, openDb } from "../src/db.js";
import { type CheckResult, runPreflight } from "../src/preflight.js";
import { CloudApiSender } from "../src/whatsapp.js";

const args = process.argv.slice(2);
const target = args.find((a) => !a.startsWith("--"));
const sendTest = args.find((a) => a.startsWith("--send-test="))?.split("=")[1]?.replace(/\D/g, "");
if (!target) {
  console.error("Usage: npm run preflight -- <clinic-id | clinics/file.json> [--send-test=919800000000]");
  process.exit(1);
}

let clinic: ClinicProfile | undefined;
let signIns: CheckResult | undefined;
if (target.endsWith(".json")) {
  const parsed = ClinicProfile.safeParse(JSON.parse(fs.readFileSync(target, "utf8")));
  if (!parsed.success) {
    console.error("The clinic file has problems:");
    for (const issue of parsed.error.issues) console.error(`  - ${issue.path.join(".")}: ${issue.message}`);
    process.exit(1);
  }
  clinic = parsed.data;
} else {
  const db = openDb(config.databasePath);
  clinic = clinicById(db, target);
  if (!clinic) {
    console.error(`No clinic "${target}" in ${config.databasePath}. Pass the clinic file instead, or run npm run add-clinic first.`);
    process.exit(1);
  }
  const owners = listStaff(db, clinic.id).filter((u) => u.role === "owner" && u.password_hash).length;
  signIns = clinicUsesLogins(db, clinic.id) && owners
    ? { level: "ok", name: "Dashboard sign-ins", detail: `${listStaff(db, clinic.id).length} person(s), ${owners} owner(s)` }
    : { level: "warn", name: "Dashboard sign-ins", detail: `none yet: staff share one link. Create the owner's sign-in with npm run add-staff -- ${clinic.id} <mobile> "<name>" --owner` };
}

const claude = new Anthropic(config.anthropicApiKey ? { apiKey: config.anthropicApiKey } : {});
const results: CheckResult[] = await runPreflight(
  { fetch, checkModel: async (model) => { await claude.models.retrieve(model); } },
  { ...config },
  clinic,
);

if (signIns) results.push(signIns);
results.push(config.operatorName && config.privacyEmail
  ? { level: "ok", name: "Privacy pages", detail: `${config.publicBaseUrl}/privacy and /data-deletion name ${config.operatorName}` }
  : { level: "warn", name: "Privacy pages", detail: "set OPERATOR_NAME and PRIVACY_EMAIL on Render, so /privacy and /data-deletion say who runs the service and where to write. Meta needs these pages to publish the app." });

if (sendTest) {
  try {
    await new CloudApiSender().sendTemplate(clinic, sendTest, clinic.templates.staffAlert, [
      "Preflight test", "This is a test alert from the receptionist setup. No action needed.", `${config.publicBaseUrl}/health`,
    ]);
    results.push({ level: "ok", name: "Test alert", detail: `accepted by Meta for +${sendTest}. Check that phone; a failure can still arrive later in the server log.` });
  } catch (err) {
    results.push({ level: "fail", name: "Test alert", detail: (err as Error).message });
  }
}

const icon = { ok: "✅", warn: "⚠️ ", fail: "❌" };
console.log(`\nGo-live check for ${clinic.name} (${clinic.id})\n`);
for (const r of results) console.log(`${icon[r.level]} ${r.name}: ${r.detail}`);
const fails = results.filter((r) => r.level === "fail").length;
const warns = results.filter((r) => r.level === "warn").length;
console.log(`\n${fails ? `${fails} problem(s) to fix` : "Ready for a live test"}${warns ? `, ${warns} warning(s)` : ""}.`);
process.exit(fails ? 1 : 0);
