// All settings come from environment variables (see .env.example).
function env(name: string, fallback = ""): string {
  return process.env[name]?.trim() || fallback;
}

export const config = {
  port: Number(env("PORT", "3000")),
  databasePath: env("DATABASE_PATH", "./data/receptionist.db"),
  publicBaseUrl: env("PUBLIC_BASE_URL", "http://localhost:3000").replace(/\/$/, ""),

  // Who runs the service, shown on the public privacy and data deletion pages (Meta asks
  // for these before an app can be published). Set them on Render; they are not secrets.
  operatorName: env("OPERATOR_NAME"),
  privacyEmail: env("PRIVACY_EMAIL"),
  // Public homepage ("/"): Meta's business verification checks that it shows the same
  // name, address and phone as the business's documents.
  productName: env("PRODUCT_NAME", "Swagatham"),
  businessAddress: env("BUSINESS_ADDRESS"),
  businessPhone: env("BUSINESS_PHONE"),
  contactEmail: env("CONTACT_EMAIL"),
  siteDemoClinic: env("SITE_DEMO_CLINIC"),

  // Claude (the AI brain). A small, cheap model is enough for a receptionist.
  aiModel: env("AI_MODEL", "claude-haiku-5-5"),
  anthropicApiKey: env("ANTHROPIC_API_KEY"),
  // Cost guard: maximum AI replies per patient per hour.
  aiMaxRepliesPerPatientPerHour: Number(env("AI_MAX_REPLIES_PER_PATIENT_PER_HOUR", "30")),

  // WhatsApp Cloud API (Meta). Leave WHATSAPP_TOKEN empty to run in demo mode
  // where outgoing messages are only logged and stored, never sent.
  whatsappToken: env("WHATSAPP_TOKEN"),
  whatsappAppSecret: env("WHATSAPP_APP_SECRET"),
  whatsappVerifyToken: env("WHATSAPP_VERIFY_TOKEN", "change-me"),
  // Meta Graph API base. Some providers expose the same API under their own URL.
  whatsappApiBase: env("WHATSAPP_API_BASE", "https://graph.facebook.com/v24.0").replace(/\/$/, ""),

  // Sarvam AI speech-to-text, for patients' voice notes. Leave the key empty to turn voice
  // notes off: patients are then asked to type, and staff are alerted.
  sarvamApiKey: env("SARVAM_API_KEY"),
  sarvamApiBase: env("SARVAM_API_BASE", "https://api.sarvam.ai").replace(/\/$/, ""),
  sarvamSttMode: env("SARVAM_STT_MODE", "codemix"),
  // Cost guard: maximum voice notes transcribed per patient per hour.
  voiceMaxPerPatientPerHour: Number(env("VOICE_MAX_PER_PATIENT_PER_HOUR", "10")),

  // Nightly backups (see docs/GO-LIVE.md). Local copies go next to the database by default.
  backupDir: env("BACKUP_DIR"),
  backupKeep: Number(env("BACKUP_KEEP", "7")),
  backupHour: Number(env("BACKUP_HOUR", "3")),
  backupTimezone: env("BACKUP_TIMEZONE", "Asia/Kolkata"),
  // Off-site copy in S3-compatible storage (Cloudflare R2, Amazon S3, ...). URL includes the bucket.
  backupS3Url: env("BACKUP_S3_URL"),
  backupS3Region: env("BACKUP_S3_REGION", "auto"),
  backupS3AccessKeyId: env("BACKUP_S3_ACCESS_KEY_ID"),
  backupS3SecretAccessKey: env("BACKUP_S3_SECRET_ACCESS_KEY"),
  backupS3Prefix: env("BACKUP_S3_PREFIX", "receptionist"),
  // 64 hex characters (openssl rand -hex 32). Keep a copy somewhere safe: without it, uploaded backups cannot be read.
  backupEncryptionKey: env("BACKUP_ENCRYPTION_KEY"),

  // Cost counter (dashboard Costs page). Only these staff phone numbers (with country code,
  // comma-separated) see it: the costs are yours, not the clinic's.
  operatorPhones: env("OPERATOR_PHONES").split(",").map((p) => p.replace(/\D/g, "")).filter(Boolean),
  // Rupees per US dollar, for AI and server prices.
  usdToInr: Number(env("USD_TO_INR", "88")),

  // Standby serves only the health and policy pages. No access to the persistent database.
  standby: env("STANDBY_MODE", "false") !== "false",
  hostingProvider: env("HOSTING_PROVIDER"),
  offsiteRetentionDays: Number(env("BACKUP_S3_RETENTION_DAYS", "0")),

  // Demo chat page at /demo/<clinicId> for showing doctors how it works.
  demoMode: env("DEMO_MODE", "false") === "true",
};

export function isWhatsAppLive(): boolean {
  return config.whatsappToken.length > 0;
}
