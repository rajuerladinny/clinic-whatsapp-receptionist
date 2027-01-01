import crypto from "node:crypto";
import type { ClinicProfile } from "./clinic.js";
import { config } from "./config.js";

export interface Button { id: string; title: string }

/** Everything the app needs to send on WhatsApp. Swap the implementation to change provider. */
export interface WhatsAppSender {
  sendText(clinic: ClinicProfile, to: string, text: string): Promise<void>;
  sendButtons(clinic: ClinicProfile, to: string, text: string, buttons: Button[]): Promise<string | void>;
  /** Approved template; needed when the 24-hour customer service window is closed. */
  sendTemplate(
    clinic: ClinicProfile, to: string, name: string, bodyParams: string[], quickReplyPayloads?: string[], language?: string,
  ): Promise<string | void>;
  /** One-time code through an approved Authentication template (the code also fills its copy-code button). */
  sendAuthCode(clinic: ClinicProfile, to: string, name: string, code: string): Promise<void>;
  /** Downloads a patient's media (e.g. a voice note) by its WhatsApp media id. */
  downloadMedia?(clinic: ClinicProfile, mediaId: string): Promise<{ data: Buffer; mimeType: string }>;
}

// Voice notes of a minute or two are well under this; anything bigger is not a voice note.
const MAX_MEDIA_BYTES = 10 * 1024 * 1024;

// Meta rejects template parameters with new lines, tabs or more than 4 spaces in a row.
export function cleanParam(s: string): string {
  return s.replace(/[\r\n\t]+/g, " ").replace(/ {4,}/g, "   ").trim().slice(0, 900) || "-";
}

export class WhatsAppSendError extends Error {
  constructor(readonly status: number, detail: string) {
    super(`WhatsApp send failed (${status}): ${detail}`);
  }
}

/** Sends through the WhatsApp Cloud API (graph.facebook.com or a compatible provider URL). */
export class CloudApiSender implements WhatsAppSender {
  async sendText(clinic: ClinicProfile, to: string, text: string) {
    await this.post(clinic, { to, type: "text", text: { body: text.slice(0, 4096), preview_url: true } });
  }

  async sendButtons(clinic: ClinicProfile, to: string, text: string, buttons: Button[]) {
    return this.post(clinic, {
      to,
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: text.slice(0, 1024) },
        action: {
          buttons: buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: b.id, title: b.title.slice(0, 20) } })),
        },
      },
    });
  }

  async sendTemplate(clinic: ClinicProfile, to: string, name: string, bodyParams: string[], quickReplyPayloads: string[] = [], language?: string) {
    const components: unknown[] = [];
    if (bodyParams.length) {
      components.push({ type: "body", parameters: bodyParams.map((t) => ({ type: "text", text: cleanParam(t) })) });
    }
    quickReplyPayloads.forEach((payload, index) =>
      components.push({ type: "button", sub_type: "quick_reply", index: String(index), parameters: [{ type: "payload", payload }] }),
    );
    return this.post(clinic, {
      to,
      type: "template",
      template: { name, language: { code: language ?? clinic.templates.language }, components },
    });
  }

  async sendAuthCode(clinic: ClinicProfile, to: string, name: string, code: string) {
    await this.post(clinic, {
      to,
      type: "template",
      template: {
        name,
        language: { code: clinic.templates.language },
        components: [
          { type: "body", parameters: [{ type: "text", text: code }] },
          { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] },
        ],
      },
    });
  }

  async downloadMedia(clinic: ClinicProfile, mediaId: string) {
    const token = clinic.accessToken || config.whatsappToken;
    const auth = { Authorization: `Bearer ${token}` };
    // Step 1: the media id gives a short-lived download URL. Step 2: fetch it with the same token.
    const metaRes = await fetch(`${config.whatsappApiBase}/${encodeURIComponent(mediaId)}`, { headers: auth });
    const meta: any = await metaRes.json().catch(() => ({}));
    if (!metaRes.ok || !meta?.url) throw new Error(`WhatsApp media lookup failed (${metaRes.status})`);
    if (Number(meta.file_size) > MAX_MEDIA_BYTES) throw new Error(`Media too large (${meta.file_size} bytes)`);
    const fileRes = await fetch(String(meta.url), { headers: auth });
    if (!fileRes.ok) throw new Error(`WhatsApp media download failed (${fileRes.status})`);
    const data = Buffer.from(await fileRes.arrayBuffer());
    if (data.length > MAX_MEDIA_BYTES) throw new Error(`Media too large (${data.length} bytes)`);
    return { data, mimeType: String(meta.mime_type ?? fileRes.headers.get("content-type") ?? "audio/ogg") };
  }

  private async post(clinic: ClinicProfile, message: Record<string, unknown>) {
    const token = clinic.accessToken || config.whatsappToken;
    const res = await fetch(`${config.whatsappApiBase}/${clinic.phoneNumberId}/messages`, {
      method: "POST", signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", ...message }),
    });
    if (!res.ok) {
      throw new WhatsAppSendError(res.status, (await res.text()).slice(0, 500));
    }
    const body = await res.json().catch(() => undefined) as { messages?: { id?: string }[] } | undefined;
    return body?.messages?.[0]?.id;
  }
}

export interface OutboxItem {
  clinicId: string;
  to: string;
  kind: "text" | "buttons" | "template";
  text: string;
  buttons?: Button[];
  template?: { name: string; params: string[]; payloads: string[]; language?: string };
  at: number;
}

/** Demo and test sender: keeps messages in memory instead of sending them. */
export class OutboxSender implements WhatsAppSender {
  constructor(private quiet = false) {}
  items: OutboxItem[] = [];
  /** Media the tests make "downloadable", by media id. */
  media = new Map<string, { data: Buffer; mimeType: string }>();

  async downloadMedia(_clinic: ClinicProfile, mediaId: string) {
    const m = this.media.get(mediaId);
    if (!m) throw new Error(`No media ${mediaId} in the demo outbox`);
    return m;
  }

  async sendText(clinic: ClinicProfile, to: string, text: string) {
    this.push({ clinicId: clinic.id, to, kind: "text", text, at: Date.now() });
  }
  async sendButtons(clinic: ClinicProfile, to: string, text: string, buttons: Button[]) {
    this.push({ clinicId: clinic.id, to, kind: "buttons", text, buttons, at: Date.now() });
  }
  async sendTemplate(clinic: ClinicProfile, to: string, name: string, params: string[], payloads: string[] = [], language?: string) {
    this.push({
      clinicId: clinic.id, to, kind: "template", text: `[template ${name}${language ? ` ${language}` : ""}] ${params.join(" | ")}`,
      template: { name, params, payloads, language: language ?? clinic.templates.language }, at: Date.now(),
    });
  }
  async sendAuthCode(clinic: ClinicProfile, to: string, name: string, code: string) {
    this.push({
      clinicId: clinic.id, to, kind: "template", text: `[template ${name}] ${code}`,
      template: { name, params: [code], payloads: [] }, at: Date.now(),
    });
  }
  private push(item: OutboxItem) {
    this.items.push(item);
    if (this.items.length > 1000) this.items.shift();
    if (!this.quiet && process.env.NODE_ENV !== "test") console.log(`[outbox] -> ${item.to}: ${item.text}`);
  }
}

/** Checks Meta's X-Hub-Signature-256 header against the raw request body. */
export function verifySignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const given = header.slice("sha256=".length);
  return given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

export type InboundEvent =
  | {
      kind: "message";
      /** Internal inbox flag when received during a pilot pause. */
      staffOnly?: boolean;
      phoneNumberId: string;
      from: string;
      name?: string;
      id: string;
      timestamp: number;
      type: string;
      text?: string;
      buttonPayload?: string;
      /** For voice notes and other media: WhatsApp media id and type. */
      mediaId?: string;
      mimeType?: string;
    }
  | { kind: "echo"; phoneNumberId: string; to: string; id: string; timestamp: number; text: string }
  /** WhatsApp could not deliver one of our messages (e.g. template not approved, number not on WhatsApp). */
  | { kind: "failed"; phoneNumberId: string; to: string; id: string; timestamp: number; code: string; title: string };

/** Turns a Cloud API webhook body into simple events. Unknown shapes are ignored. */
export function parseWebhook(body: any, receipts?: { phoneNumberId: string; id: string }[]): InboundEvent[] {
  const events: InboundEvent[] = [];
  for (const entry of body?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      const value = change?.value ?? {};
      const phoneNumberId = String(value?.metadata?.phone_number_id ?? "");
      if (!phoneNumberId) continue;

      if (change.field === "messages") {
        const names = new Map<string, string>(
          (value.contacts ?? []).map((c: any) => [String(c.wa_id), String(c.profile?.name ?? "")]),
        );
        for (const m of value.messages ?? []) {
          const ev: InboundEvent = {
            kind: "message",
            phoneNumberId,
            from: String(m.from),
            name: names.get(String(m.from)) || undefined,
            id: String(m.id),
            timestamp: Number(m.timestamp) * 1000 || Date.now(),
            type: String(m.type),
          };
          if (m.type === "text") ev.text = String(m.text?.body ?? "");
          if (m.type === "audio" && m.audio?.id) {
            ev.mediaId = String(m.audio.id);
            ev.mimeType = String(m.audio.mime_type ?? "audio/ogg");
          }
          if (m.type === "button") {
            ev.buttonPayload = m.button?.payload ? String(m.button.payload) : undefined;
            ev.text = String(m.button?.text ?? "");
          }
          if (m.type === "interactive") {
            const reply = m.interactive?.button_reply ?? m.interactive?.list_reply;
            ev.buttonPayload = reply?.id ? String(reply.id) : undefined;
            ev.text = String(reply?.title ?? "");
          }
          events.push(ev);
        }
        // Count delivered/read receipts separately. They never enter patient chats.
        for (const st of value.statuses ?? []) {
          if ((st?.status === "delivered" || st?.status === "read") && st.id) {
            receipts?.push({ phoneNumberId, id: String(st.id) });
          }
          if (st?.status !== "failed") continue;
          const err = st.errors?.[0] ?? {};
          events.push({
            kind: "failed",
            phoneNumberId,
            to: String(st.recipient_id ?? ""),
            id: `failed:${String(st.id)}`,
            timestamp: Number(st.timestamp) * 1000 || Date.now(),
            code: String(err.code ?? "unknown"),
            title: String(err.error_data?.details ?? err.title ?? err.message ?? "Message failed").slice(0, 200),
          });
        }
      }

      // Messages the clinic staff send from the WhatsApp Business app (coexistence).
      if (change.field === "smb_message_echoes") {
        for (const m of value.message_echoes ?? []) {
          events.push({
            kind: "echo",
            phoneNumberId,
            to: String(m.to),
            id: String(m.id),
            timestamp: Number(m.timestamp) * 1000 || Date.now(),
            text: m.type === "text" ? String(m.text?.body ?? "") : `[${m.type}]`,
          });
        }
      }
    }
  }
  return events;
}
