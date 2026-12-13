import { makeAnthropicClient } from "./ai.js";
import { config, isWhatsAppLive } from "./config.js";
import { allClinics, openDb } from "./db.js";
import type { AppCtx } from "./handler.js";
import { startScheduler } from "./scheduler.js";
import { createServer } from "./server.js";
import { CloudApiSender, OutboxSender } from "./whatsapp.js";

const db = openDb(config.databasePath);
const ctx: AppCtx = {
  db,
  sender: isWhatsAppLive() ? new CloudApiSender() : new OutboxSender(),
  ai: makeAnthropicClient(),
  log: (msg, err) => console.error(`[${new Date().toISOString()}] ${msg}`, err ?? ""),
};

createServer(ctx).listen(config.port, () => {
  console.log(`Receptionist listening on port ${config.port}`);
  console.log(`WhatsApp: ${isWhatsAppLive() ? "LIVE" : "demo mode (messages are only logged)"}`);
  console.log(`Clinics loaded: ${allClinics(db).map((c) => c.id).join(", ") || "none yet (run npm run add-clinic)"}`);
  if (config.demoMode) console.log(`Demo chat: ${config.publicBaseUrl}/demo/<clinic-id>`);
});
startScheduler(ctx);
