// Usage: npm run preflight -- <clinic-id | clinics/file.json> [--send-test=919800000000 | --rehearsal]
// Checks everything a live pilot needs (see docs/GO-LIVE.md). Exits 1 if any check fails.
// --send-test sends one staff_alert template to that number: the only check that sends.
import fs from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { ClinicProfile } from "../src/clinic.js";
import { config } from "../src/config.js";
import Database from "better-sqlite3";
import { profileRevision, savePreflight } from "../src/rehearsal.js";
import { clinicById } from "../src/db.js";
import { type CheckResult, checkSignIns, runPreflight } from "../src/preflight.js";
import { CloudApiSender } from "../src/whatsapp.js";

const args = process.argv.slice(2);
const rehearsal = args.includes("--rehearsal");
const target = args.find((a) => !a.startsWith("--"));
const sendTest = args.find((a) => a.startsWith("--send-test="))?.split("=")[1]?.replace(/\D/g, "");
if (!target || (rehearsal && (target.endsWith(".json") || config.standby || config.demoMode || args.some(a => a.startsWith("--send-test"))))) {
  if (rehearsal) console.error("A rehearsal requires an installed clinic ID on an active, non-demo host without --send-test.");
  console.error("Usage: npm run preflight -- <clinic-id | clinics/file.json> [--send-test=919800000000 | --rehearsal]");
  process.exit(1);
}

let clinic: ClinicProfile | undefined;
let signIns: CheckResult | undefined;
let revision: number | undefined;
if (target.endsWith(".json")) {
  const parsed = ClinicProfile.safeParse(JSON.parse(fs.readFileSync(target, "utf8")));
  if (!parsed.success) {
    console.error("The clinic file has problems:");
    for (const issue of parsed.error.issues) console.error(`  - ${issue.path.join(".")}: ${issue.message}`);
    process.exit(1);
  }
  clinic = parsed.data;
} else {
  if (!fs.existsSync(config.databasePath)) {
    console.error("No database found. Check DATABASE_PATH or run add-clinic for a new installation.");
    process.exit(1);
  }
  const db = new Database(config.databasePath, { readonly: true, fileMustExist: true });
  ({ clinic, revision, signIns } = db.transaction(() => ({
    clinic: clinicById(db, target), revision: profileRevision(db, target), signIns: checkSignIns(db, target),
  }))());
  if (!clinic) {
    console.error(`No clinic "${target}" in ${config.databasePath}. Pass the clinic file instead, or run npm run add-clinic first.`);
    process.exit(1);
  }
  db.close();
}

const results: CheckResult[] = await runPreflight(
  { fetch, checkModel: async (model) => {
    const claude = new Anthropic(config.anthropicApiKey ? { apiKey: config.anthropicApiKey } : {});
    await claude.models.retrieve(model);
  } },
  { ...config },
  clinic,
);

results.push(signIns ?? { level: "warn", name: "Dashboard sign-ins", detail: "File check only. Run preflight with the installed clinic ID to verify sign-ins." });

if (rehearsal && clinic && revision !== undefined) {
  const db = new Database(config.databasePath, { fileMustExist: true });
  try {
    if (!clinic.businessAccountId) {
      results.push({ level: "fail", name: "Phone rehearsal", detail: "Set businessAccountId to verify templates and the webhook subscription." });
    }
    const run = savePreflight(db, clinic, revision, config, results, Date.now());
    console.log(`Phone rehearsal #${run} recorded. Open Rehearsal in the signed-in dashboard. No messages sent.`);
  } catch (err) {
    results.push({ level: "fail", name: "Phone rehearsal", detail: `Could not record preflight. Check the installed schema and retry. ${(err as Error).message}` });
  } finally {
    db.close();
  }
}

if (sendTest && (config.standby || config.demoMode || !signIns || results.some(r => r.level === "fail"))) {
  results.push({ level: "fail", name: "Test alert", detail: "Skipped until preflight passes for an installed clinic on the active host." });
} else if (sendTest) {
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
console.log(`\n${fails ? `${fails} problem(s) to fix` : signIns ? "Ready for a controlled test" : "File checks only. Verify the installed clinic before testing"}${warns ? `, ${warns} warning(s)` : ""}.`);
process.exit(fails ? 1 : 0);
