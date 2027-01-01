import { recoverInbox } from "./inbox.js";
import { recoverSends } from "./notifications.js";
import { makeAnthropicClient } from "./ai.js";
import { config, isWhatsAppLive } from "./config.js";
import { allClinics } from "./db.js";
import { openHost } from "./host.js";
import type { AppCtx } from "./handler.js";
import { startScheduler } from "./scheduler.js";
import { createServer } from "./server.js";
import { backupConfigFrom, backupConfigProblems, runBackupIfDue } from "./backup.js";
import { RazorpayGateway } from "./razorpay.js";
import { MeteredSender } from "./costs.js";
import { SarvamTranscriber } from "./voice.js";
import { CloudApiSender, OutboxSender } from "./whatsapp.js";

const host = openHost(config.databasePath, config.standby);
process.once("exit", host.close);
const { db } = host;
const ctx: AppCtx = {
  db,
  // Live messages are counted for the Costs page; demo messages cost nothing.
  sender: isWhatsAppLive() ? new MeteredSender(new CloudApiSender(), db) : new OutboxSender(),
  ai: makeAnthropicClient(),
  payments: new RazorpayGateway(),
  transcriber: config.sarvamApiKey
    ? new SarvamTranscriber({ apiKey: config.sarvamApiKey, baseUrl: config.sarvamApiBase, mode: config.sarvamSttMode })
    : undefined,
  log: (msg, err) => console.error(`[${new Date().toISOString()}] ${msg}`, err ?? ""),
};

const scheduler = !config.standby;
if (scheduler) {
  recoverSends(db, Date.now());
  recoverInbox(db, Date.now());
}
createServer(ctx, { scheduler }).listen(config.port, () => {
  console.log(`Receptionist listening on port ${config.port}`);
  if (config.standby) return console.log("Standby. Only health and privacy pages are available.");
  startScheduler(ctx);
  console.log(`WhatsApp: ${isWhatsAppLive() ? "token configured" : "outbox only"}`);
  console.log(`Voice notes: ${config.sarvamApiKey ? "on (Sarvam AI)" : "off (SARVAM_API_KEY not set)"}`);
  console.log(`Clinics loaded: ${allClinics(db).map((c) => c.id).join(", ") || "none yet (run npm run add-clinic)"}`);
  if (config.demoMode) console.log(`Demo chat: ${config.publicBaseUrl}/demo/smile-dental-demo`);
});

// Nightly backup, checked every few minutes; runs once a day after BACKUP_HOUR.
if (!config.standby && config.databasePath !== ":memory:") {
  const backup = backupConfigFrom(config);
  const problems = backupConfigProblems(backup);
  if (problems.length) console.error(`Backups are not set up correctly: ${problems.join(" ")}`);
  console.log(`Backups: nightly after ${config.backupHour}:00 (${config.backupTimezone}) to ${backup.dir}${backup.s3 ? " and off-site storage" : " only (no off-site copy)"}`);
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await runBackupIfDue(db, backup, { hour: config.backupHour, timezone: config.backupTimezone, log: ctx.log });
    } finally {
      busy = false;
    }
  };
  setTimeout(tick, 30_000);
  setInterval(tick, 5 * 60 * 1000);
}
