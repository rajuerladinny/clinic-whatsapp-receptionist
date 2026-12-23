import crypto from "node:crypto";
import express from "express";
import { config, isWhatsAppLive } from "./config.js";
import { dashboardRouter, esc } from "./dashboard.js";
import { clinicById } from "./db.js";
import { demoPage } from "./demo.js";
import { deletionPage, privacyPage, type PolicyFacts } from "./privacy.js";
import { homePage } from "./site.js";
import { lastBackupStatus } from "./backup.js";
import { depositsOn, handlePaid } from "./deposits.js";
import { type AppCtx, handleEvent } from "./handler.js";
import { verifyRazorpaySignature } from "./razorpay.js";
import { OutboxSender, parseWebhook, verifySignature } from "./whatsapp.js";

export function createServer(ctx: AppCtx, opts: { demo?: boolean; appSecret?: string } = {}): express.Express {
  const app = express();
  app.disable("x-powered-by");
  // Render (and most hosts) put one proxy in front: use the real client IP for sign-in limits.
  app.set("trust proxy", 1);
  // Dashboard links carry the clinic key in the URL: never leak it to other sites,
  // search engines or shared caches.
  app.use((_req, res, next) => {
    res.set("Referrer-Policy", "no-referrer");
    res.set("X-Robots-Tag", "noindex, nofollow");
    res.set("X-Content-Type-Options", "nosniff");
    next();
  });
  const appSecret = opts.appSecret ?? config.whatsappAppSecret;

  app.get("/health", (_req, res) => {
    const b = lastBackupStatus();
    res.json({
      ok: true,
      whatsapp: isWhatsAppLive() ? "live" : "demo",
      // Only whether the last nightly backup worked and when; no file names or errors.
      backup: b ? { ok: b.ok, at: new Date(b.at).toISOString() } : "none since start",
    });
  });

  // Public privacy policy and data deletion pages (Meta needs both URLs to publish the app).
  const facts = (): PolicyFacts => ({
    operatorName: config.operatorName, privacyEmail: config.privacyEmail,
    voiceNotes: !!config.sarvamApiKey, offsiteBackups: !!config.backupS3Url, backupDays: config.backupKeep,
  });
  app.get("/privacy", (_req, res) => void res.send(privacyPage(facts())));
  app.get("/data-deletion", (_req, res) => void res.send(deletionPage(facts())));

  // Meta calls this once when you save the webhook URL in the app dashboard.
  app.get("/webhook", (req, res) => {
    if (req.query["hub.mode"] === "subscribe" && req.query["hub.verify_token"] === config.whatsappVerifyToken) {
      res.status(200).send(String(req.query["hub.challenge"] ?? ""));
    } else {
      res.sendStatus(403);
    }
  });

  app.post("/webhook", express.raw({ type: "*/*", limit: "1mb" }), (req, res) => {
    const raw = req.body as Buffer;
    if (appSecret) {
      if (!verifySignature(raw, req.get("x-hub-signature-256"), appSecret)) return void res.sendStatus(401);
    } else if (isWhatsAppLive()) {
      ctx.log?.("WHATSAPP_APP_SECRET is not set; refusing webhook");
      return void res.sendStatus(401);
    }
    let body: unknown;
    try {
      body = JSON.parse(raw.toString("utf8"));
    } catch {
      return void res.sendStatus(400);
    }
    res.sendStatus(200); // answer Meta quickly, then work
    for (const ev of parseWebhook(body)) {
      handleEvent(ctx, ev).catch((err) => ctx.log?.("Webhook handling failed", err));
    }
  });

  // Razorpay calls this when a payment link is paid. Each clinic has its own Razorpay account and
  // webhook secret, so each has its own URL: /payments/razorpay/<clinic-id>.
  app.post("/payments/razorpay/:clinicId", express.raw({ type: "*/*", limit: "1mb" }), (req, res) => {
    const clinic = clinicById(ctx.db, String(req.params.clinicId));
    if (!clinic || !depositsOn(clinic)) return void res.sendStatus(404);
    const raw = req.body as Buffer;
    if (!verifyRazorpaySignature(raw, req.get("x-razorpay-signature"), clinic.payments.razorpayWebhookSecret!)) {
      return void res.sendStatus(401);
    }
    let body: any;
    try {
      body = JSON.parse(raw.toString("utf8"));
    } catch {
      return void res.sendStatus(400);
    }
    res.sendStatus(200);
    if (body?.event !== "payment_link.paid") return; // other events are not needed
    const linkId = String(body?.payload?.payment_link?.entity?.id ?? "");
    const paymentId = String(body?.payload?.payment?.entity?.id ?? "");
    if (!linkId) return;
    handlePaid(ctx, clinic, linkId, paymentId, ctx.now?.() ?? Date.now()).catch((err) => ctx.log?.("Razorpay webhook failed", err));
  });

  app.use("/dashboard", (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); }, dashboardRouter(ctx));

  if (opts.demo ?? config.demoMode) mountDemo(app, ctx);

  // Public homepage for the product. Business details come from settings, not the code.
  app.get("/", (_req, res) => {
    res.send(homePage({
      productName: config.productName, businessName: config.operatorName,
      businessAddress: config.businessAddress, businessPhone: config.businessPhone,
      contactEmail: config.contactEmail || config.privacyEmail, demoClinicId: config.siteDemoClinic,
    }));
  });
  return app;
}

/**
 * Demo chat page for sales visits: /demo/<clinicId>. Works like WhatsApp but nothing
 * is sent to real phones. Uses its own outbox so it never touches live numbers.
 */
function mountDemo(app: express.Express, ctx: AppCtx) {
  const outbox = new OutboxSender();
  const demoCtx: AppCtx = { ...ctx, sender: outbox };

  app.post("/demo/:clinicId/send", express.json({ limit: "20kb" }), async (req, res) => {
    const clinic = clinicById(ctx.db, String(req.params.clinicId));
    if (!clinic) return void res.status(404).json({ error: "unknown clinic" });
    const from = String(req.body?.from ?? "").replace(/\D/g, "").slice(0, 15);
    const text = String(req.body?.text ?? "").slice(0, 1000);
    const buttonPayload = req.body?.buttonPayload ? String(req.body.buttonPayload).slice(0, 100) : undefined;
    if (!/^\d{10,15}$/.test(from) || (!text && !buttonPayload)) return void res.status(400).json({ error: "bad input" });
    const before = outbox.items.length;
    await handleEvent(demoCtx, {
      kind: "message", phoneNumberId: clinic.phoneNumberId, from, id: `demo-${crypto.randomUUID()}`,
      timestamp: Date.now(), type: buttonPayload ? "interactive" : "text", text, buttonPayload, name: "Demo patient",
    });
    const replies = outbox.items.slice(before).filter((i) => i.to === from);
    res.json({ replies: replies.map((r) => ({ text: r.text, buttons: r.buttons ?? [] })) });
  });

  app.get("/demo/:clinicId", (req, res) => {
    const clinic = clinicById(ctx.db, String(req.params.clinicId));
    if (!clinic) return void res.status(404).send("Unknown clinic");
    res.send(demoPage(clinic));
  });
}
