import crypto from "node:crypto";
import type { ClinicProfile } from "./clinic.js";
import { config } from "./config.js";

export interface Button { id: string; title: string }

/** Everything the app needs to send on WhatsApp. Swap the implementation to change provider. */
export interface WhatsAppSender {
  sendText(clinic: ClinicProfile, to: string, text: string): Promise<void>;
  sendButtons(clinic: ClinicProfile, to: string, text: string, buttons: Button[]): Promise<void>;
  /** Approved template; needed when the 24-hour customer service window is closed. */
  sendTemplate(
    clinic: ClinicProfile, to: string, name: string, bodyParams: string[], quickReplyPayloads?: string[],
  ): Promise<void>;
}

// Meta rejects template parameters with new lines, tabs or more than 4 spaces in a row.
export function cleanParam(s: string): string {
  return s.replace(/[\r\n\t]+/g, " ").replace(/ {4,}/g, "   ").trim().slice(0, 900) || "-";
}

/** Sends through the WhatsApp Cloud API (graph.facebook.com or a compatible provider URL). */
export class CloudApiSender implements WhatsAppSender {
  async sendText(clinic: ClinicProfile, to: string, text: string) {
    await this.post(clinic, { to, type: "text", text: { body: text.slice(0, 4096), preview_url: true } });
  }

  async sendButtons(clinic: ClinicProfile, to: string, text: string, buttons: Button[]) {
    await this.post(clinic, {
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

  async sendTemplate(clinic: ClinicProfile, to: string, name: string, bodyParams: string[], quickReplyPayloads: string[] = []) {
    const components: unknown[] = [];
    if (bodyParams.length) {
      components.push({ type: "body", parameters: bodyParams.map((t) => ({ type: "text", text: cleanParam(t) })) });
    }
    quickReplyPayloads.forEach((payload, index) =>
      components.push({ type: "button", sub_type: "quick_reply", index: String(index), parameters: [{ type: "payload", payload }] }),
    );
    await this.post(clinic, {
      to,
      type: "template",
      template: { name, language: { code: clinic.templates.language }, components },
    });
  }

  private async post(clinic: ClinicProfile, message: Record<string, unknown>) {
    const token = clinic.accessToken || config.whatsappToken;
    const res = await fetch(`${config.whatsappApiBase}/${clinic.phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", ...message }),
    });
    if (!res.ok) {
      throw new Error(`WhatsApp send failed (${res.status}): ${(await res.text()).slice(0, 500)}`);
    }
  }
}

export interface OutboxItem {
  clinicId: string;
  to: string;
  kind: "text" | "buttons" | "template";
  text: string;
  buttons?: Button[];
  template?: { name: string; params: string[]; payloads: string[] };
  at: number;
}

/** Demo and test sender: keeps messages in memory instead of sending them. */
export class OutboxSender implements WhatsAppSender {
  items: OutboxItem[] = [];

  async sendText(clinic: ClinicProfile, to: string, text: string) {
    this.push({ clinicId: clinic.id, to, kind: "text", text, at: Date.now() });
  }
  async sendButtons(clinic: ClinicProfile, to: string, text: string, buttons: Button[]) {
    this.push({ clinicId: clinic.id, to, kind: "buttons", text, buttons, at: Date.now() });
  }
  async sendTemplate(clinic: ClinicProfile, to: string, name: string, params: string[], payloads: string[] = []) {
    this.push({
      clinicId: clinic.id, to, kind: "template", text: `[template ${name}] ${params.join(" | ")}`,
      template: { name, params, payloads }, at: Date.now(),
    });
  }
  private push(item: OutboxItem) {
    this.items.push(item);
    if (this.items.length > 1000) this.items.shift();
    if (process.env.NODE_ENV !== "test") console.log(`[outbox] -> ${item.to}: ${item.text}`);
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
      phoneNumberId: string;
      from: string;
      name?: string;
      id: string;
      timestamp: number;
      type: string;
      text?: string;
      buttonPayload?: string;
    }
  | { kind: "echo"; phoneNumberId: string; to: string; id: string; timestamp: number; text: string }
  /** WhatsApp could not deliver one of our messages (e.g. template not approved, number not on WhatsApp). */
  | { kind: "failed"; phoneNumberId: string; to: string; id: string; timestamp: number; code: string; title: string };

/** Turns a Cloud API webhook body into simple events. Unknown shapes are ignored. */
export function parseWebhook(body: any): InboundEvent[] {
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
        // Delivery receipts. Only failures matter: they are the only way to learn that a
        // reminder or staff alert never arrived (Meta accepts the send, then fails it later).
        for (const st of value.statuses ?? []) {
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
