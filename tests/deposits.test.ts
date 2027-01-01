import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { getAppointment, paymentForAppointment, recentMessages } from "../src/db.js";
import { handleEvent } from "../src/handler.js";
import { checkPayments, checkSettings } from "../src/preflight.js";
import { type PaymentGateway, type PaymentLinkRequest, RazorpayGateway, verifyRazorpaySignature } from "../src/razorpay.js";
import { runScheduler } from "../src/scheduler.js";
import { createServer } from "../src/server.js";
import { localToUtc } from "../src/time.js";
import { NOW, setup, textEvent } from "./helpers.js";

const P = "919811111111";
const MIN = 60_000;
const at = (date: string, time: string) => localToUtc(date, time, "Asia/Kolkata");
const payments = {
  depositRupees: 100, holdMinutes: 30, note: "It is adjusted in your fee at the clinic.",
  razorpayKeyId: "rzp_test_key", razorpayKeySecret: "key-secret", razorpayWebhookSecret: "webhook-secret",
};

class FakeGateway implements PaymentGateway {
  created: PaymentLinkRequest[] = [];
  cancelled: string[] = [];
  fail = false;
  async createLink(_c: unknown, req: PaymentLinkRequest) {
    if (this.fail) throw new Error("Razorpay POST /payment_links failed (401) Authentication failed");
    this.created.push(req);
    return { id: `plink_${this.created.length}`, shortUrl: `https://rzp.io/rzp/test${this.created.length}` };
  }
  async cancelLink(_c: unknown, id: string) { this.cancelled.push(id); }
}

const book = (time = "10:00", date = "2026-12-17", name = "Amit") =>
  ({ tools: [{ name: "book_appointment", input: { patient_name: name, date, time, reason: "Tooth pain" } }] });

function withDeposits(steps: Parameters<typeof setup>[0], clinic: Parameters<typeof setup>[1] = {}) {
  const s = setup(steps, { payments, ...clinic });
  const gateway = new FakeGateway();
  s.ctx.payments = gateway;
  return { ...s, gateway };
}
const toPatient = (s: ReturnType<typeof setup>) => s.sender.items.filter((i) => i.to === P);
const toolResult = (s: ReturnType<typeof setup>, n: number) => JSON.stringify(s.ai.requests[n].messages.at(-1));

describe("booking with an advance deposit", () => {
  it("holds the slot, tells Claude, and sends the Razorpay link after the reply", async () => {
    const s = withDeposits([book(), { text: "Thu 17 Dec 10:00 AM hold ho gaya. ₹100 advance pay karein." }]);
    await handleEvent(s.ctx, textEvent(s.clinic, P, "Kal 10 baje book kar do, Amit"));
    expect(toolResult(s, 1)).toContain('\\"required\\":true');
    expect(toolResult(s, 1)).toContain('\\"amount\\":\\"₹100\\"');
    expect(toolResult(s, 1)).toContain('\\"hold_minutes\\":30');
    expect(s.gateway.created[0]).toMatchObject({
      amountPaise: 10000, expiresAt: NOW + 30 * MIN, customer: { contact: `+${P}` },
      notes: { clinic_id: s.clinic.id },
    });
    const msgs = toPatient(s);
    expect(msgs).toHaveLength(2);
    expect(msgs[0].text).toContain("hold ho gaya");
    expect(msgs[1].text).toContain("https://rzp.io/rzp/test1");
    expect(msgs[1].text).toContain("30 minutes");
    const appt = getAppointment(s.db, 1)!;
    expect(paymentForAppointment(s.db, appt.id)).toMatchObject({ status: "awaiting", link_id: "plink_1", hold_until: NOW + 30 * MIN });
    expect(JSON.stringify(s.ai.requests[0].system)).toContain("advance_payment");
  });

  it("is off without all the Razorpay values", async () => {
    const s = withDeposits([book(), { text: "Booked" }], { payments: { ...payments, razorpayWebhookSecret: undefined } });
    await handleEvent(s.ctx, textEvent(s.clinic, P, "book"));
    expect(toolResult(s, 1)).not.toContain("deposit");
    expect(s.gateway.created).toHaveLength(0);
    expect(JSON.stringify(s.ai.requests[0].system)).not.toContain("advance_payment");
  });

  it("asks no deposit when the appointment is too soon to hold the slot", async () => {
    // NOW is 11:00; a 11:30 slot leaves no time for a 16-minute hold ending 15 minutes before.
    const s = withDeposits([book("11:30", "2026-12-16"), { text: "Booked" }]);
    await handleEvent(s.ctx, textEvent(s.clinic, P, "book"));
    expect(s.gateway.created).toHaveLength(0);
  });

  it("preserves the booking and one deposit link when the model fails after the booking tool", async () => {
    const s = withDeposits([book()]);
    const create = s.ai.messages.create;
    s.ai.messages.create = async params => {
      if (s.ai.requests.length) throw new Error("offline");
      return create(params);
    };
    const ev = textEvent(s.clinic, P, "book");
    await handleEvent(s.ctx, ev);
    await handleEvent(s.ctx, ev);
    expect(s.gateway.created).toHaveLength(1);
    expect(paymentForAppointment(s.db, 1)?.status).toBe("awaiting");
    expect(toPatient(s).filter(i => i.text.includes("https://rzp.io/"))).toHaveLength(1);
    expect(s.sender.items.some(i => i.template?.params[1].includes("AI service error"))).toBe(true);
  });

  it("keeps the booking without a deposit when the link cannot be made", async () => {
    const s = withDeposits([book(), { text: "Booked" }]);
    s.gateway.fail = true;
    await handleEvent(s.ctx, textEvent(s.clinic, P, "book"));
    expect(paymentForAppointment(s.db, 1)!.status).toBe("failed");
    expect(getAppointment(s.db, 1)!.status).toBe("booked");
    expect(recentMessages(s.db, s.clinic.id, P, 1)[0].body).toContain("could not be created");
    await runScheduler(s.ctx, NOW + 40 * MIN);
    expect(getAppointment(s.db, 1)!.status).toBe("booked");
  });
});

describe("unpaid holds", () => {
  it("releases the slot when the advance is not paid in time, and sends no reminder meanwhile", async () => {
    const s = withDeposits([book("10:00", "2026-12-16"), { text: "held" }], {});
    s.setNow(at("2026-12-16", "08:00"));
    await handleEvent(s.ctx, textEvent(s.clinic, P, "book"));
    const before = s.sender.items.length;
    await runScheduler(s.ctx, at("2026-12-16", "08:20")); // 2-hour reminder is due, but the slot is only held
    expect(s.sender.items.length).toBe(before);
    await runScheduler(s.ctx, at("2026-12-16", "08:33"));
    expect(getAppointment(s.db, 1)!.status).toBe("cancelled");
    expect(paymentForAppointment(s.db, 1)!.status).toBe("expired");
    expect(s.gateway.cancelled).toEqual(["plink_1"]);
    expect(toPatient(s).at(-1)!.text).toContain("slot has been released");
  });
});

describe("Razorpay paid notices", () => {
  const servers: { close(): void }[] = [];
  afterEach(() => servers.splice(0).forEach((x) => x.close()));
  async function start(s: ReturnType<typeof setup>) {
    const server = createServer(s.ctx).listen(0);
    servers.push(server);
    await new Promise((r) => server.once("listening", r));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  const notice = (linkId: string) => JSON.stringify({
    entity: "event", event: "payment_link.paid",
    payload: { payment_link: { entity: { id: linkId, status: "paid" } }, payment: { entity: { id: "pay_123", amount: 10000 } } },
  });
  const sign = (body: string, secret = "webhook-secret") => crypto.createHmac("sha256", secret).update(body).digest("hex");
  const post = (base: string, clinicId: string, body: string, sig: string) =>
    fetch(`${base}/payments/razorpay/${clinicId}`, { method: "POST", headers: { "content-type": "application/json", "x-razorpay-signature": sig }, body });
  const settle = () => new Promise((r) => setTimeout(r, 50));

  it("confirms the appointment once, and refuses unsigned or unknown requests", async () => {
    const s = withDeposits([book(), { text: "held" }]);
    await handleEvent(s.ctx, textEvent(s.clinic, P, "book"));
    const base = await start(s);
    const body = notice("plink_1");
    expect((await post(base, s.clinic.id, body, sign(body, "wrong"))).status).toBe(401);
    expect((await post(base, "no-such-clinic", body, sign(body))).status).toBe(404);
    expect((await post(base, s.clinic.id, body, sign(body))).status).toBe(200);
    expect((await post(base, s.clinic.id, body, sign(body))).status).toBe(200);
    await settle();
    expect(getAppointment(s.db, 1)!.status).toBe("confirmed");
    expect(paymentForAppointment(s.db, 1)).toMatchObject({ status: "paid", razorpay_payment_id: "pay_123" });
    expect(toPatient(s).filter((m) => m.text.includes("Payment received"))).toHaveLength(1);
    await runScheduler(s.ctx, NOW + 40 * MIN);
    expect(getAppointment(s.db, 1)!.status).toBe("confirmed");
  });

  it("commits the receipt with the payment or requests redelivery for both", async () => {
    const s = withDeposits([book(), { text: "held" }]);
    await handleEvent(s.ctx, textEvent(s.clinic, P, "book"));
    const base = await start(s);
    const body = notice("plink_1");
    s.db.exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON notifications
      BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    expect((await post(base, s.clinic.id, body, sign(body))).status).toBe(503);
    expect(paymentForAppointment(s.db, 1)?.status).toBe("awaiting");
    expect(getAppointment(s.db, 1)?.status).toBe("booked");
    s.db.exec("DROP TRIGGER fail_receipt");
    const { recordPaid } = await import("../src/deposits.js");
    expect(recordPaid(s.ctx, s.clinic, "plink_1", "pay_123", NOW)).toHaveLength(1);
    // Crash after commit but before sending the receipt, followed by a duplicate callback.
    expect((await post(base, s.clinic.id, body, sign(body))).status).toBe(200);
    await runScheduler(s.ctx);
    await runScheduler(s.ctx);
    expect(getAppointment(s.db, 1)?.status).toBe("confirmed");
    expect(toPatient(s).filter(m => m.text.includes("Payment received"))).toHaveLength(1);
  });

  it("alerts staff when the advance arrives after the slot was released", async () => {
    const s = withDeposits([book(), { text: "held" }]);
    await handleEvent(s.ctx, textEvent(s.clinic, P, "book"));
    await runScheduler(s.ctx, NOW + 33 * MIN);
    const base = await start(s);
    const body = notice("plink_1");
    await post(base, s.clinic.id, body, sign(body));
    await settle();
    expect(paymentForAppointment(s.db, 1)!.status).toBe("refund_due");
    expect(s.sender.items.some((i) => i.template?.name === "staff_alert" && i.template.params[1].includes("after the slot"))).toBe(true);
    expect(toPatient(s).at(-1)!.text).toContain("already been released");
  });
});

describe("cancelling and rescheduling", () => {
  async function paidBooking(steps: NonNullable<Parameters<typeof setup>[0]>) {
    const s = withDeposits([book(), { text: "held" }, ...steps]);
    await handleEvent(s.ctx, textEvent(s.clinic, P, "book"));
    const { handlePaid } = await import("../src/deposits.js");
    await handlePaid(s.ctx, s.clinic, "plink_1", "pay_1", NOW + MIN);
    return s;
  }

  it("moves a paid visit in place without making another link or changing the payment", async () => {
    const move = { tools: [{ name: "reschedule_appointment", input: { appointment_id: 1, date: "2026-12-17", time: "11:00" } }] };
    const s = await paidBooking([move, move, { text: "Moved" }]);
    const payment = paymentForAppointment(s.db, 1);
    await handleEvent(s.ctx, textEvent(s.clinic, P, "11 instead"));
    expect(getAppointment(s.db, 1)).toMatchObject({ status: "confirmed", time: "11:00", schedule_version: 1 });
    expect(paymentForAppointment(s.db, 1)).toEqual(payment);
    expect(getAppointment(s.db, 2)).toBeUndefined();
    expect(s.gateway.created).toHaveLength(1);
    expect(s.gateway.cancelled).toHaveLength(0);
  });

  it("leaves an unpaid hold and its original link intact during a move request", async () => {
    const s = withDeposits([book(), { text: "held" },
      { tools: [{ name: "reschedule_appointment", input: { appointment_id: 1, date: "2026-12-17", time: "11:00" } }] },
      { text: "Please contact staff" }]);
    await handleEvent(s.ctx, textEvent(s.clinic, P, "book"));
    await handleEvent(s.ctx, textEvent(s.clinic, P, "11 instead"));
    expect(toolResult(s, 3)).toContain("Deposit still pending");
    expect(getAppointment(s.db, 1)).toMatchObject({ time: "10:00", schedule_version: 0 });
    expect(paymentForAppointment(s.db, 1)).toMatchObject({ status: "awaiting", link_id: "plink_1" });
    expect(s.gateway.created).toHaveLength(1);
  });

  it("moves a paid advance to the new time when the patient reschedules (book new, then cancel old)", async () => {
    const s = await paidBooking([
      { tools: [{ name: "book_appointment", input: { patient_name: "Amit", date: "2026-12-18", time: "10:00", reason: "" } }] },
      { tools: [{ name: "cancel_appointment", input: { appointment_id: 1 } }] },
      { text: "Fri 18 Dec 10:00 AM confirm, dobara pay nahi karna." },
    ]);
    s.gateway.created.length = 0;
    await handleEvent(s.ctx, textEvent(s.clinic, P, "Friday kar do"));
    expect(toolResult(s, 4)).toContain("moves to the new booking");
    expect(s.gateway.created).toHaveLength(0);
    expect(paymentForAppointment(s.db, 2)).toMatchObject({ status: "paid", amount_paise: 10000 });
    expect(getAppointment(s.db, 2)!.status).toBe("confirmed");
    expect(toPatient(s).at(-1)!.text).toContain("dobara pay nahi");
  });

  it("reuses a paid advance when the patient cancels first and then books again", async () => {
    const s = await paidBooking([
      { tools: [{ name: "cancel_appointment", input: { appointment_id: 1 } }] },
      { text: "Cancelled" },
      { tools: [{ name: "book_appointment", input: { patient_name: "Amit", date: "2026-12-18", time: "11:00", reason: "" } }] },
      { text: "Booked, advance already paid" },
    ]);
    s.setNow(NOW + 5 * MIN);
    await handleEvent(s.ctx, textEvent(s.clinic, P, "cancel kar do"));
    // On its own, cancelling a paid booking asks staff about a refund...
    expect(paymentForAppointment(s.db, 1)!.status).toBe("refund_due");
    expect(s.sender.items.some((i) => i.template?.name === "staff_alert" && i.template.params[1].includes("Refund it in Razorpay"))).toBe(true);
    expect(toolResult(s, 3)).toContain("clinic team will contact them");
    // ...but booking again within 60 days uses that advance.
    s.gateway.created.length = 0;
    await handleEvent(s.ctx, textEvent(s.clinic, P, "Friday 11 baje book karo"));
    expect(toolResult(s, 5)).toContain("already_paid");
    expect(s.gateway.created).toHaveLength(0);
    expect(paymentForAppointment(s.db, 2)!.status).toBe("paid");
    expect(getAppointment(s.db, 2)!.status).toBe("confirmed");
  });
});

describe("dashboard", () => {
  const servers: { close(): void }[] = [];
  afterEach(() => servers.splice(0).forEach((x) => x.close()));

  it("shows the deposit, lets staff skip it, and cancelling releases the link", async () => {
    const s = withDeposits([book(), { text: "held" }, book("11:00", "2026-12-17", "Sunita"), { text: "held" }]);
    await handleEvent(s.ctx, textEvent(s.clinic, P, "book"));
    await handleEvent(s.ctx, textEvent(s.clinic, P, "aur ek 11 baje"));
    const server = createServer(s.ctx).listen(0);
    servers.push(server);
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/dashboard/${s.clinic.id}`;
    const key = s.clinic.dashboardKey;
    const post = (path: string, fields: Record<string, string>) =>
      fetch(`${base}${path}`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ k: key, ...fields }) });

    let html = await (await fetch(`${base}?k=${key}&date=2026-12-17`)).text();
    expect(html).toContain("Awaiting ₹100");
    expect(html).toContain("Skip deposit");

    await post("/appointments/1/waive-deposit", { date: "2026-12-17" });
    expect(paymentForAppointment(s.db, 1)!.status).toBe("waived");
    await post("/appointments/2/status", { status: "cancelled", date: "2026-12-17" });
    expect(paymentForAppointment(s.db, 2)!.status).toBe("cancelled");
    expect(s.gateway.cancelled).toEqual(["plink_1", "plink_2"]);
    html = await (await fetch(`${base}?k=${key}&date=2026-12-17`)).text();
    expect(html).toContain("Deposit skipped");
    await runScheduler(s.ctx, NOW + 40 * MIN);
    expect(getAppointment(s.db, 1)!.status).toBe("booked"); // a skipped deposit never releases the slot
  });
});

describe("Razorpay client", () => {
  it("creates a link with Basic auth and the right fields, and cancels it", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ id: "plink_ABC", short_url: "https://rzp.io/rzp/abc", status: "created" }), { status: 200 });
    }) as unknown as typeof fetch;
    const { clinic } = setup([], { payments });
    const g = new RazorpayGateway({ fetch: f });
    const link = await g.createLink(clinic, {
      amountPaise: 10000, expiresAt: 1_800_000_000_500, referenceId: "appt-1-pay-1", description: "Advance",
      customer: { name: "Amit", contact: "+919811111111" }, notes: { appointment_id: "1" },
    });
    expect(link).toEqual({ id: "plink_ABC", shortUrl: "https://rzp.io/rzp/abc" });
    expect(calls[0].url).toBe("https://api.razorpay.com/v1/payment_links");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from("rzp_test_key:key-secret").toString("base64")}`);
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({
      amount: 10000, currency: "INR", accept_partial: false, expire_by: 1_800_000_000, reference_id: "appt-1-pay-1",
      notify: { sms: false, email: false }, customer: { contact: "+919811111111" },
    });
    await g.cancelLink(clinic, "plink_ABC");
    expect(calls[1].url).toBe("https://api.razorpay.com/v1/payment_links/plink_ABC/cancel");
    expect(calls[1].init.method).toBe("POST");
  });

  it("reports Razorpay's error description", async () => {
    const f = (async () => new Response(JSON.stringify({ error: { code: "BAD_REQUEST_ERROR", description: "The api key provided is invalid" } }), { status: 401 })) as unknown as typeof fetch;
    const { clinic } = setup([], { payments });
    await expect(new RazorpayGateway({ fetch: f }).cancelLink(clinic, "plink_1")).rejects.toThrow("failed (401) The api key provided is invalid");
  });

  it("checks webhook signatures", () => {
    const body = Buffer.from('{"event":"payment_link.paid"}');
    const sig = crypto.createHmac("sha256", "s3cret").update(body).digest("hex");
    expect(verifyRazorpaySignature(body, sig, "s3cret")).toBe(true);
    expect(verifyRazorpaySignature(body, sig, "other")).toBe(false);
    expect(verifyRazorpaySignature(body, undefined, "s3cret")).toBe(false);
  });
});

describe("preflight", () => {
  const env = { publicBaseUrl: "https://x.onrender.com", whatsappToken: "t", whatsappAppSecret: "s", whatsappVerifyToken: "v-long", anthropicApiKey: "k", whatsappApiBase: "", aiModel: "", demoMode: false };
  const find = (c: Parameters<typeof checkSettings>[1]) => checkSettings(env, c).find((x) => x.name === "Advance deposits")!;

  it("reports deposits off, half set up, or on with the webhook URL", () => {
    const { clinic } = setup();
    expect(find(clinic).level).toBe("ok");
    expect(find({ ...clinic, payments: { ...payments, razorpayKeySecret: undefined } }).level).toBe("fail");
    const on = find({ ...clinic, payments });
    expect(on.level).toBe("ok");
    expect(on.detail).toContain("https://x.onrender.com/payments/razorpay/smile-dental-demo");
  });

  it("checks the Razorpay keys read-only", async () => {
    const { clinic } = setup([], { payments });
    const ok = (async () => new Response(JSON.stringify({ items: [] }), { status: 200 })) as unknown as typeof fetch;
    const bad = (async () => new Response(JSON.stringify({ error: { description: "Authentication failed" } }), { status: 401 })) as unknown as typeof fetch;
    expect((await checkPayments({ fetch: ok, checkModel: async () => {} }, clinic))[0].level).toBe("ok");
    expect((await checkPayments({ fetch: bad, checkModel: async () => {} }, clinic))[0].detail).toContain("Authentication failed");
    expect(await checkPayments({ fetch: ok, checkModel: async () => {} }, setup().clinic)).toEqual([]);
  });
});
