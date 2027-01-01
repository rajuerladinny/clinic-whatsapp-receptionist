import crypto from "node:crypto";
import fs from "node:fs";
import express from "express";
import { ClinicProfile } from "./clinic.js";
import { openDb, upsertClinic } from "./db.js";
import { demoPage } from "./demo.js";
import { type AppCtx, handleEvent } from "./handler.js";
import { OutboxSender } from "./whatsapp.js";

export const DEMO_ID = "smile-dental-demo";
const IDLE_MS = 30 * 60_000;
const MAX_SESSIONS = 32;

/** Only the model and clock are shared. The demo cannot look up a clinic in the host database. */
export function demoRouter({ ai, now }: Pick<AppCtx, "ai" | "now">) {
  const router = express.Router();
  const raw = JSON.parse(fs.readFileSync(new URL("../clinics/example-clinic.json", import.meta.url), "utf8"));
  if (raw.id !== DEMO_ID || raw.phoneNumberId !== "000000000000000") {
    throw new Error("Restore the fictional example clinic before enabling the demo.");
  }
  const clinic = ClinicProfile.parse({
    ...raw, accessToken: undefined, businessAccountId: undefined, staffPhones: [],
    payments: undefined, voiceNotes: false, dashboardKey: crypto.randomUUID(),
  });
  type Session = { db: AppCtx["db"]; timer?: NodeJS.Timeout; busy: boolean };
  const sessions = new Map<string, Session>();
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  router.get("/" + DEMO_ID, (_req, res) => { res.send(demoPage(clinic)); });
  router.post("/" + DEMO_ID + "/send", express.json({ limit: "20kb" }), async (req, res) => {
    const text = String(req.body?.text ?? "").trim().slice(0, 1000);
    const buttonPayload = req.body?.buttonPayload ? String(req.body.buttonPayload).slice(0, 100) : undefined;
    if (!text && !buttonPayload) return void res.status(400).json({ error: "bad input" });

    // Never trust a phone number supplied by the browser. Each session has its own calendar and chat.
    let id = req.headers.cookie?.match(/(?:^|;\s*)demo_session=([\da-f-]{36})(?:;|$)/)?.[1] ?? "";
    let session = sessions.get(id);
    if (!session) {
      if (sessions.size >= MAX_SESSIONS) return void res.status(429).json({ error: "demo busy" });
      id = crypto.randomUUID();
      const db = openDb(":memory:");
      upsertClinic(db, clinic);
      session = { db, busy: false };
      sessions.set(id, session);
      res.cookie("demo_session", id, { httpOnly: true, sameSite: "strict", secure: req.secure, path: "/demo" });
    }
    if (session.busy) return void res.status(409).json({ error: "reply in progress" });
    session.busy = true;
    clearTimeout(session.timer);
    const sender = new OutboxSender(true);
    try {
      await handleEvent({ db: session.db, sender, ai, now }, {
        kind: "message", phoneNumberId: clinic.phoneNumberId, from: "000000000000", id: crypto.randomUUID(),
        timestamp: now?.() ?? Date.now(), type: buttonPayload ? "interactive" : "text", text, buttonPayload, name: "Demo patient",
      });
      res.json({ replies: sender.items.map(r => ({ text: r.text, buttons: r.buttons ?? [] })) });
    } finally {
      session.busy = false;
      session.timer = setTimeout(() => {
        sessions.delete(id);
        session.db.close();
      }, IDLE_MS).unref();
    }
  });
  return router;
}
