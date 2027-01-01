import express from "express";
import { config, isWhatsAppLive } from "./config.js";
import { dashboardRouter } from "./dashboard.js";
import { clinicById } from "./db.js";
import { DEMO_ID, demoRouter } from "./demo-router.js";
import { deletionPage, privacyPage, policyFacts } from "./privacy.js";
import { homePage } from "./site.js";
import { lastBackupStatus } from "./backup.js";
import { depositsOn, recordPaid } from "./deposits.js";
import { acceptEvents } from "./inbox.js";
import { sendQueued } from "./notifications.js";
import { type AppCtx, processInbox } from "./handler.js";
import { verifyRazorpaySignature } from "./razorpay.js";
import { parseWebhook, verifySignature } from "./whatsapp.js";

export function createServer(ctx: AppCtx, opts: { demo?: boolean; appSecret?: string; standby?: boolean; scheduler?: boolean } = {}): express.Express {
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
  const standby = opts.standby ?? config.standby;
  const demo = !standby && (opts.demo ?? config.demoMode);
  const appSecret = opts.appSecret ?? config.whatsappAppSecret;

  app.get("/health", (_req, res) => {
    const b = lastBackupStatus();
    res.json({
      ok: true,
      whatsapp: isWhatsAppLive() ? "configured" : "disabled",
      standby, demo, scheduler: !standby && !!opts.scheduler,
      // Only whether the last nightly backup worked and when; no file names or errors.
      backup: b ? { ok: b.ok, at: new Date(b.at).toISOString() } : "none since start",
    });
  });

  // Public privacy policy and data deletion pages (Meta needs both URLs to publish the app).
  const facts = policyFacts(config);
  app.get("/privacy", (_req, res) => void res.send(privacyPage(facts)));
  app.get("/data-deletion", (_req, res) => void res.send(deletionPage(facts)));

  // A standby host must not acknowledge events, expose the dashboard or mutate a restored database.
  if (standby) {
    app.use((_req, res) => { res.status(503).send("Standby"); });
    return app;
  }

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
    const receipts: { phoneNumberId: string; id: string }[] = [];
    let events;
    try {
      events = parseWebhook(JSON.parse(raw.toString("utf8")), receipts);
    } catch {
      return void res.sendStatus(400);
    }
    try {
      acceptEvents(ctx, events, receipts);
    } catch (err) {
      ctx.log?.("Could not persist webhook", err);
      return void res.sendStatus(503);
    }
    res.sendStatus(200);
    void processInbox(ctx).catch(err => ctx.log?.("Inbox processing failed", err));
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
    if (body?.event !== "payment_link.paid") return void res.sendStatus(200);
    const linkId = String(body?.payload?.payment_link?.entity?.id ?? "");
    const paymentId = String(body?.payload?.payment?.entity?.id ?? "");
    if (!linkId) return void res.sendStatus(400);
    const now = ctx.now?.() ?? Date.now();
    let ids;
    try {
      ids = recordPaid(ctx, clinic, linkId, paymentId, now);
    } catch (err) {
      ctx.log?.("Could not persist payment", err);
      return void res.sendStatus(503);
    }
    // A paid event can race the creation of the local link. Request redelivery.
    if (!ids) return void res.sendStatus(503);
    res.sendStatus(200);
    void sendQueued(ctx, ids, now).catch(err => ctx.log?.("Payment notification failed", err));
  });

  app.use("/dashboard", (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); }, dashboardRouter(ctx));

  if (demo) app.use("/demo", demoRouter(ctx));

  // Public homepage for the product. Business details come from settings, not the code.
  app.get("/", (_req, res) => {
    res.send(homePage({
      productName: config.productName, businessName: config.operatorName,
      businessAddress: config.businessAddress, businessPhone: config.businessPhone,
      contactEmail: config.contactEmail || config.privacyEmail, demoClinicId: demo && config.siteDemoClinic === DEMO_ID ? DEMO_ID : "",
    }));
  });
  return app;
}
