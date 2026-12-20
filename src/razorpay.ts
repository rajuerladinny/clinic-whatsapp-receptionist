// Razorpay Payment Links, called directly over HTTPS. The calls follow Razorpay's official
// `razorpay` Node SDK: base https://api.razorpay.com/v1, HTTP Basic auth with the key id and
// secret, POST /payment_links to create, POST /payment_links/{id}/cancel to cancel, and webhooks
// signed with HMAC-SHA256 of the raw body (hex) in the X-Razorpay-Signature header.
import crypto from "node:crypto";
import type { ClinicProfile } from "./clinic.js";

export interface PaymentLinkRequest {
  amountPaise: number;
  /** Unix time in ms when the link stops working. */
  expiresAt: number;
  referenceId: string;
  description: string;
  customer: { name: string; contact: string };
  notes: Record<string, string>;
}

/** Anything that can make and cancel payment links. Swap the implementation to change provider. */
export interface PaymentGateway {
  createLink(clinic: ClinicProfile, req: PaymentLinkRequest): Promise<{ id: string; shortUrl: string }>;
  cancelLink(clinic: ClinicProfile, linkId: string): Promise<void>;
}

export class RazorpayGateway implements PaymentGateway {
  constructor(private opts: { baseUrl?: string; fetch?: typeof fetch } = {}) {}

  async createLink(clinic: ClinicProfile, req: PaymentLinkRequest) {
    const body = await this.call(clinic, "POST", "/payment_links", {
      amount: req.amountPaise,
      currency: "INR",
      accept_partial: false,
      expire_by: Math.floor(req.expiresAt / 1000),
      reference_id: req.referenceId,
      description: req.description,
      customer: req.customer,
      // The receptionist sends the link on WhatsApp itself; no SMS or email from Razorpay.
      notify: { sms: false, email: false },
      reminder_enable: false,
      notes: req.notes,
    });
    if (!body?.id || !body?.short_url) throw new Error("Razorpay returned no payment link");
    return { id: String(body.id), shortUrl: String(body.short_url) };
  }

  async cancelLink(clinic: ClinicProfile, linkId: string) {
    await this.call(clinic, "POST", `/payment_links/${encodeURIComponent(linkId)}/cancel`);
  }

  /** Read-only key check for `npm run preflight`. */
  async checkKeys(clinic: ClinicProfile) {
    await this.call(clinic, "GET", "/payment_links?count=1");
  }

  private async call(clinic: ClinicProfile, method: string, path: string, json?: unknown): Promise<any> {
    const { razorpayKeyId: id, razorpayKeySecret: secret } = clinic.payments;
    if (!id || !secret) throw new Error("Razorpay keys are not set for this clinic");
    const res = await (this.opts.fetch ?? fetch)(`${(this.opts.baseUrl ?? "https://api.razorpay.com/v1").replace(/\/$/, "")}${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`,
        ...(json ? { "Content-Type": "application/json" } : {}),
      },
      body: json ? JSON.stringify(json) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`Razorpay ${method} ${path.split("?")[0]} failed (${res.status}) ${body?.error?.description ?? ""}`.trim().slice(0, 300));
    }
    return body;
  }
}

/** Checks Razorpay's X-Razorpay-Signature header against the raw webhook body. */
export function verifyRazorpaySignature(rawBody: Buffer, header: string | undefined, secret: string): boolean {
  if (!header || !secret) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  return header.length === expected.length && crypto.timingSafeEqual(Buffer.from(header), Buffer.from(expected));
}
