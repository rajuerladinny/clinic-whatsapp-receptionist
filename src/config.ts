// All settings come from environment variables (see .env.example).
function env(name: string, fallback = ""): string {
  return process.env[name]?.trim() || fallback;
}

export const config = {
  port: Number(env("PORT", "3000")),
  databasePath: env("DATABASE_PATH", "./data/receptionist.db"),
  publicBaseUrl: env("PUBLIC_BASE_URL", "http://localhost:3000").replace(/\/$/, ""),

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

  // Demo chat page at /demo/<clinicId> for showing doctors how it works.
  demoMode: env("DEMO_MODE", "false") === "true",
};

export function isWhatsAppLive(): boolean {
  return config.whatsappToken.length > 0;
}
