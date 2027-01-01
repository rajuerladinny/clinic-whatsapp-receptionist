// Cost counter: what each clinic costs you (the operator) to run, so you can price the service.
// The app records usage as it happens (AI tokens, WhatsApp template messages, voice-note seconds)
// and the Costs page turns it into rupees with the public prices below. These are estimates:
// your real bills are on the Anthropic, Meta, Sarvam and Render dashboards.
import type { ClinicProfile } from "./clinic.js";
import { config } from "./config.js";
import type { Db } from "./db.js";
import type { Button, WhatsAppSender } from "./whatsapp.js";

/** Public list prices, checked on 22 Dec 2026. Update them here when the providers change them. */
export const RATES = {
  asOf: "22 Dec 2026",
  /** Claude Haiku 5.5, prompts up to 100K tokens (the receptionist's are far smaller). */
  aiModel: "claude-haiku-5-5",
  aiInputUsdPerMTok: 0.10,
  aiOutputUsdPerMTok: 0.50,
  /** Prompt caching: writing the cache costs more than normal input, reading it far less. */
  aiCacheWriteFactor: 1.25,
  aiCacheReadFactor: 0.1,
  /** Meta's per-message rates for India, before GST. Replies inside the 24-hour window are free. */
  whatsappInr: { utility: 0.115, marketing: 0.8631, authentication: 0.115 } as Record<WaCategory, number>,
  gst: 0.18,
  /** Sarvam speech-to-text. */
  voiceInrPerHour: 30,
  /** Render Starter web service ($7) plus a 1 GB disk ($0.25), shared by every clinic on the server. */
  serverUsdPerMonth: 7.25,
};

export type WaCategory = "utility" | "marketing" | "authentication";

export type UsageKind =
  | "ai_calls" | "ai_input" | "ai_output" | "ai_cache_write" | "ai_cache_read"
  | "wa_free" | `wa_${WaCategory}`
  | "voice_notes" | "voice_seconds";

export function recordUsage(db: Db, clinicId: string, kind: UsageKind, amount: number, at = Date.now()) {
  if (!(amount > 0)) return;
  db.prepare("INSERT INTO usage (clinic_id, at, kind, amount) VALUES (?, ?, ?, ?)").run(clinicId, at, kind, amount);
}

/** Token counts from one Claude response (the API's `usage` object). */
export function recordAiUsage(
  db: Db, clinicId: string,
  usage: { input_tokens?: number | null; output_tokens?: number | null; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null } | undefined,
  at = Date.now(),
) {
  recordUsage(db, clinicId, "ai_calls", 1, at);
  if (!usage) return;
  recordUsage(db, clinicId, "ai_input", usage.input_tokens ?? 0, at);
  recordUsage(db, clinicId, "ai_output", usage.output_tokens ?? 0, at);
  recordUsage(db, clinicId, "ai_cache_write", usage.cache_creation_input_tokens ?? 0, at);
  recordUsage(db, clinicId, "ai_cache_read", usage.cache_read_input_tokens ?? 0, at);
}

/**
 * Meta charges by template category. The app knows its templates' purposes: the password-reset
 * code is an Authentication template; a review request asks for something, so Meta may class it
 * as Marketing (counted at that higher rate to be safe); the rest are Utility.
 */
export function templateCategory(clinic: ClinicProfile, name: string): WaCategory {
  if (name === clinic.templates.loginCode) return "authentication";
  if (name === clinic.templates.reviewRequest) return "marketing";
  return "utility";
}

/** Wraps the real WhatsApp sender and counts each message once it has been sent. */
export class MeteredSender implements WhatsAppSender {
  downloadMedia?: WhatsAppSender["downloadMedia"];
  constructor(private inner: WhatsAppSender, private db: Db, private now: () => number = Date.now) {
    if (inner.downloadMedia) this.downloadMedia = inner.downloadMedia.bind(inner);
  }
  async sendText(clinic: ClinicProfile, to: string, text: string) {
    await this.inner.sendText(clinic, to, text);
    recordUsage(this.db, clinic.id, "wa_free", 1, this.now());
  }
  async sendButtons(clinic: ClinicProfile, to: string, text: string, buttons: Button[]) {
    const id = await this.inner.sendButtons(clinic, to, text, buttons);
    recordUsage(this.db, clinic.id, "wa_free", 1, this.now());
    return id;
  }
  async sendTemplate(clinic: ClinicProfile, to: string, name: string, bodyParams: string[], quickReplyPayloads?: string[], language?: string) {
    const id = await this.inner.sendTemplate(clinic, to, name, bodyParams, quickReplyPayloads, language);
    recordUsage(this.db, clinic.id, `wa_${templateCategory(clinic, name)}`, 1, this.now());
    return id;
  }
  async sendAuthCode(clinic: ClinicProfile, to: string, name: string, code: string) {
    await this.inner.sendAuthCode(clinic, to, name, code);
    recordUsage(this.db, clinic.id, "wa_authentication", 1, this.now());
  }
}

/**
 * Length of a recording in seconds. WhatsApp voice notes are Ogg Opus: the last page's granule
 * position counts 48 kHz samples. Other formats are estimated from size (about 16 kbit/s).
 */
export function audioSeconds(data: Buffer): number {
  const last = data.lastIndexOf("OggS");
  if (last >= 0 && last + 14 <= data.length && data.includes("OpusHead")) {
    const granule = Number(data.readBigUInt64LE(last + 6));
    if (granule > 0 && granule < 48_000 * 3600) return granule / 48_000;
  }
  return data.length / 2000;
}

export interface CostLine { label: string; detail: string; inr: number }
export interface CostSummary {
  lines: CostLine[];
  total: number;
  bookings: number;
  perBooking: number | null;
  clinics: number;
  /** Set when the AI model is not the one the rates are for. */
  rateNote?: string;
}

const usdToInr = () => config.usdToInr;

/** Costs of one clinic between two times (ms). `monthShare` is the fraction of a month for the server share. */
export function costSummary(db: Db, clinicId: string, from: number, to: number, monthShare: number): CostSummary {
  const rows = db.prepare("SELECT kind, SUM(amount) AS n FROM usage WHERE clinic_id = ? AND at >= ? AND at < ? GROUP BY kind")
    .all(clinicId, from, to) as { kind: UsageKind; n: number }[];
  const n = (k: UsageKind) => rows.find((r) => r.kind === k)?.n ?? 0;
  const fx = usdToInr();

  const aiInr = (
    n("ai_input") * RATES.aiInputUsdPerMTok
    + n("ai_cache_write") * RATES.aiInputUsdPerMTok * RATES.aiCacheWriteFactor
    + n("ai_cache_read") * RATES.aiInputUsdPerMTok * RATES.aiCacheReadFactor
    + n("ai_output") * RATES.aiOutputUsdPerMTok
  ) / 1e6 * fx;
  const tokens = n("ai_input") + n("ai_cache_write") + n("ai_cache_read") + n("ai_output");

  const wa = (c: WaCategory) => n(`wa_${c}`) * RATES.whatsappInr[c];
  const waInr = wa("utility") + wa("marketing") + wa("authentication");
  const voiceInr = n("voice_seconds") / 3600 * RATES.voiceInrPerHour;
  const clinics = Math.max(1, (db.prepare("SELECT COUNT(*) AS c FROM clinics WHERE active = 1").get() as { c: number }).c);
  const serverInr = RATES.serverUsdPerMonth * fx * monthShare / clinics;

  const lines: CostLine[] = [
    { label: "AI replies", detail: `${many(n("ai_calls"), "AI call")}, ${compact(tokens)} tokens`, inr: aiInr },
    { label: "WhatsApp replies", detail: `${many(n("wa_free"), "message")} inside the 24-hour window (free)`, inr: 0 },
    { label: "Reminders and alerts", detail: `${many(n("wa_utility"), "utility template")}`, inr: wa("utility") },
    { label: "Review requests", detail: `${many(n("wa_marketing"), "template")} at the marketing rate`, inr: wa("marketing") },
    { label: "Sign-in codes", detail: `${many(n("wa_authentication"), "authentication template")}`, inr: wa("authentication") },
    { label: "GST on WhatsApp", detail: `${Math.round(RATES.gst * 100)}%`, inr: waInr * RATES.gst },
    { label: "Voice notes", detail: `${many(n("voice_notes"), "note")}, ${minutes(n("voice_seconds"))}`, inr: voiceInr },
    { label: "Server", detail: clinics === 1 ? "this server's only clinic" : `share of a server for ${clinics} clinics`, inr: serverInr },
  ];
  const total = lines.reduce((s, l) => s + l.inr, 0);
  const bookings = (db.prepare("SELECT COUNT(*) AS c FROM appointments WHERE clinic_id = ? AND created_at >= ? AND created_at < ?")
    .get(clinicId, from, to) as { c: number }).c;
  return {
    lines, total, bookings, clinics,
    perBooking: bookings ? total / bookings : null,
    rateNote: config.aiModel === RATES.aiModel ? undefined : `AI prices are for ${RATES.aiModel}; this server uses ${config.aiModel}.`,
  };
}

const count = (x: number) => Math.round(x).toLocaleString("en-IN");
/** "1 template", "2 templates". */
const many = (x: number, word: string) => `${count(x)} ${word}${Math.round(x) === 1 ? "" : "s"}`;
function compact(x: number): string {
  if (x >= 1e6) return `${(x / 1e6).toFixed(1)}M`;
  if (x >= 1e3) return `${(x / 1e3).toFixed(x >= 1e4 ? 0 : 1)}K`;
  return String(Math.round(x));
}
function minutes(sec: number): string {
  if (sec < 60) return `${Math.round(sec)} sec`;
  return `${(sec / 60).toFixed(sec >= 600 ? 0 : 1)} min`;
}

/** ₹1,234.56 for small sums, ₹1,235 for larger ones. */
export function inr(x: number): string {
  return "₹" + x.toLocaleString("en-IN", { minimumFractionDigits: x < 100 ? 2 : 0, maximumFractionDigits: x < 100 ? 2 : 0 });
}

/** Operators (you) see costs; clinic staff, owners included, do not. */
export function isOperator(phone: string | undefined | null): boolean {
  return !!phone && config.operatorPhones.includes(phone);
}
