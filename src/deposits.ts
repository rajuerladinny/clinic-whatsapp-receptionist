import type { ClinicProfile } from "./clinic.js";
import {
  type Appointment, type Db, type Payment, addMessage, expiredHolds, getAppointment, getPatient, insertPayment, paymentByLink,
  paymentForAppointment, reusableDeposit, setAppointmentStatus, updatePayment, upcomingForPatient,
} from "./db.js";
import { type AppCtx, raiseHandover } from "./handler.js";
import { friendly } from "./time.js";

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
// Razorpay needs a link's expiry to be at least 15 minutes ahead; keep a minute of margin.
const MIN_HOLD_MS = 16 * MIN;
// A hold always ends this long before the appointment, so an unpaid slot can still be used.
const HOLD_ENDS_BEFORE_START_MS = 15 * MIN;
// A deposit paid for a cancelled appointment is reused for a new booking within this time.
const REUSE_WITHIN_MS = 60 * DAY;
// Release a hold this long after its link expires, in case Razorpay's "paid" notice is late.
export const HOLD_GRACE_MS = 2 * MIN;

/** Deposits are on only when the clinic set an amount and all three Razorpay values. */
export function depositsOn(clinic: ClinicProfile): boolean {
  const p = clinic.payments;
  return !!(p.depositRupees && p.razorpayKeyId && p.razorpayKeySecret && p.razorpayWebhookSecret);
}

export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

export type DepositPlan =
  | { kind: "none" }
  | { kind: "already_paid"; amount: string }
  | { kind: "needed"; amount: string; holdMinutes: number };

/**
 * Decides the deposit for a booking the receptionist just made (runs inside the booking tool, so
 * Claude can tell the patient). Reuses a deposit the patient paid for an appointment they
 * cancelled; otherwise holds the slot and records a deposit for the link to be sent after the reply.
 * Bookings too close to their time to hold get no deposit.
 */
export function planDeposit(db: Db, clinic: ClinicProfile, appt: Appointment, now: number): DepositPlan {
  if (!depositsOn(clinic)) return { kind: "none" };
  const reuse = reusableDeposit(db, clinic.id, appt.wa_id, now - REUSE_WITHIN_MS);
  if (reuse) {
    moveDeposit(db, reuse, appt, now);
    return { kind: "already_paid", amount: rupees(reuse.amount_paise) };
  }
  const holdUntil = Math.min(now + clinic.payments.holdMinutes * MIN, appt.start_at - HOLD_ENDS_BEFORE_START_MS);
  if (holdUntil - now < MIN_HOLD_MS) return { kind: "none" };
  const p = insertPayment(db, appt, clinic.payments.depositRupees! * 100, holdUntil, now);
  return { kind: "needed", amount: rupees(p.amount_paise), holdMinutes: Math.floor((holdUntil - now) / MIN) };
}

function moveDeposit(db: Db, paid: Payment, to: Appointment, now: number) {
  updatePayment(db, paid.id, now, { appointment_id: to.id, status: "paid" });
  setAppointmentStatus(db, to.id, "confirmed");
  addMessage(db, to.clinic_id, to.wa_id, "system",
    `Deposit ${rupees(paid.amount_paise)} moved from appointment #${paid.appointment_id} to #${to.id}.`, now);
}

/** After the receptionist's reply: creates and sends the payment link for each new hold. */
export async function sendDepositLinks(ctx: AppCtx, clinic: ClinicProfile, booked: Appointment[], now: number) {
  for (const appt of booked) {
    const p = paymentForAppointment(ctx.db, appt.id);
    if (!p || p.status !== "new" || p.appointment_id !== appt.id) continue;
    const patient = getPatient(ctx.db, clinic.id, appt.wa_id);
    try {
      if (!ctx.payments) throw new Error("no payment gateway on this server");
      const link = await ctx.payments.createLink(clinic, {
        amountPaise: p.amount_paise,
        expiresAt: p.hold_until,
        referenceId: `appt-${appt.id}-pay-${p.id}`,
        description: `Advance for ${appt.patient_name}, ${friendly(appt.date, appt.time)}, ${clinic.name}`.slice(0, 2000),
        customer: { name: patient?.name || appt.patient_name, contact: `+${appt.wa_id}` },
        notes: { clinic_id: clinic.id, appointment_id: String(appt.id) },
      });
      updatePayment(ctx.db, p.id, now, { status: "awaiting", link_id: link.id, short_url: link.shortUrl });
      const minutes = Math.max(1, Math.floor((p.hold_until - now) / MIN));
      const amount = rupees(p.amount_paise);
      const text =
        `Slot ${minutes} minute ke liye hold hai ⏳ Confirm karne ke liye ${amount} advance yahan pay karein (UPI/card):\n${link.shortUrl}\n` +
        `Payment na hone par slot release ho jayega.\n\n` +
        `Your slot is held for ${minutes} minutes. Please pay the ${amount} advance at the link above to confirm. ${clinic.payments.note}`;
      await ctx.sender.sendText(clinic, appt.wa_id, text);
      addMessage(ctx.db, clinic.id, appt.wa_id, "bot", text, now);
    } catch (err) {
      // The booking stands without a deposit rather than losing the patient.
      updatePayment(ctx.db, p.id, now, { status: "failed" });
      addMessage(ctx.db, clinic.id, appt.wa_id, "system",
        `The payment link for appointment #${appt.id} could not be created, so it was kept without a deposit.`, now);
      ctx.log?.(`Payment link failed for appointment ${appt.id}`, err);
    }
  }
}

/**
 * After an appointment is cancelled (by the patient through the receptionist, or by staff).
 * An unpaid hold's link is cancelled. A paid deposit moves to the patient's new booking if they are
 * rescheduling (the receptionist books the new time first, then cancels the old one); otherwise
 * staff are asked to decide on a refund.
 */
export async function afterCancel(ctx: AppCtx, clinic: ClinicProfile, appointmentId: number, now: number) {
  const p = paymentForAppointment(ctx.db, appointmentId);
  if (!p || p.appointment_id !== appointmentId) return;
  if (p.status === "new" || p.status === "awaiting") {
    updatePayment(ctx.db, p.id, now, { status: "cancelled" });
    await cancelLinkQuietly(ctx, clinic, p);
    return;
  }
  if (p.status !== "paid") return;

  const target = upcomingForPatient(ctx.db, clinic.id, p.wa_id, now)
    .map((a) => ({ a, hold: paymentForAppointment(ctx.db, a.id) }))
    .find((x) => x.hold && (x.hold.status === "new" || x.hold.status === "awaiting"));
  if (target) {
    updatePayment(ctx.db, target.hold!.id, now, { status: "cancelled" });
    await cancelLinkQuietly(ctx, clinic, target.hold!);
    moveDeposit(ctx.db, p, target.a, now); // the receptionist's reply already told the patient
    return;
  }
  updatePayment(ctx.db, p.id, now, { status: "refund_due" });
  const appt = getAppointment(ctx.db, appointmentId);
  const patient = getPatient(ctx.db, clinic.id, p.wa_id);
  await raiseHandover(ctx, clinic, p.wa_id, patient?.name ?? null, "unanswered",
    `Cancelled ${appt ? friendly(appt.date, appt.time) : `appointment #${appointmentId}`} after paying a ${rupees(p.amount_paise)} advance. Refund it in Razorpay if your policy allows.`);
}

/** Runs every minute: releases slots whose deposit was not paid in time. */
export async function releaseUnpaidHolds(ctx: AppCtx, clinics: Map<string, ClinicProfile>, now: number) {
  for (const p of expiredHolds(ctx.db, now - HOLD_GRACE_MS)) {
    const clinic = clinics.get(p.clinic_id);
    updatePayment(ctx.db, p.id, now, { status: "expired" });
    if (!clinic) continue;
    await cancelLinkQuietly(ctx, clinic, p);
    const appt = getAppointment(ctx.db, p.appointment_id);
    if (!appt || (appt.status !== "booked" && appt.status !== "confirmed")) continue;
    setAppointmentStatus(ctx.db, appt.id, "cancelled");
    const when = friendly(appt.date, appt.time);
    await tell(ctx, clinic, p.wa_id,
      `Advance payment nahi mila, isliye *${when}* ka slot release kar diya gaya hai. Dobara book karna ho to yahan message karein. 🙏\n` +
      `We did not receive the advance, so the ${when} slot has been released. Message us here to book again.`, now);
  }
}

/** Razorpay says a payment link was paid. Safe to call more than once for the same link. */
export async function handlePaid(ctx: AppCtx, clinic: ClinicProfile, linkId: string, razorpayPaymentId: string, now: number) {
  const p = paymentByLink(ctx.db, clinic.id, linkId);
  if (!p) {
    ctx.log?.(`Razorpay paid notice for unknown link ${linkId} (${clinic.id})`);
    return;
  }
  if (p.status === "paid" || p.status === "refund_due") return; // already handled
  const wasHeld = p.status === "new" || p.status === "awaiting";
  const appt = getAppointment(ctx.db, p.appointment_id);
  const active = appt && (appt.status === "booked" || appt.status === "confirmed");
  updatePayment(ctx.db, p.id, now, {
    status: wasHeld && active ? "paid" : "refund_due", paid_at: now, razorpay_payment_id: razorpayPaymentId || null,
  });
  const amount = rupees(p.amount_paise);
  if (wasHeld && active) {
    setAppointmentStatus(ctx.db, appt.id, "confirmed");
    await tell(ctx, clinic, p.wa_id,
      `${amount} mil gaye, dhanyavaad! ✅ Aapka appointment confirm hai: *${friendly(appt.date, appt.time)}*.\n` +
      `Payment received. Your appointment is confirmed.`, now);
    return;
  }
  // Paid after the slot was released, or after staff skipped the deposit or the visit was cancelled.
  const patient = getPatient(ctx.db, clinic.id, p.wa_id);
  await raiseHandover(ctx, clinic, p.wa_id, patient?.name ?? null, "unanswered",
    `Paid ${amount} after the slot${appt ? ` (${friendly(appt.date, appt.time)})` : ""} was released or cancelled. Rebook the patient, or refund in Razorpay.`);
  await tell(ctx, clinic, p.wa_id,
    `${amount} mil gaye, dhanyavaad. Slot pehle hi release ho chuka tha, clinic team aapko jaldi call karegi. 🙏\n` +
    `Payment received, but the slot had already been released. The clinic team will call you shortly.`, now);
}

/** Staff chose to skip the deposit for this appointment: the slot stays booked. */
export async function waiveDeposit(ctx: AppCtx, clinic: ClinicProfile, appointmentId: number, now: number): Promise<boolean> {
  const p = paymentForAppointment(ctx.db, appointmentId);
  if (!p || p.appointment_id !== appointmentId || (p.status !== "new" && p.status !== "awaiting")) return false;
  updatePayment(ctx.db, p.id, now, { status: "waived" });
  await cancelLinkQuietly(ctx, clinic, p);
  return true;
}

/**
 * For the cancel tool, before cancelling: what happens to a deposit already paid for this
 * appointment, so Claude tells the patient the right thing.
 */
export function depositNoteForCancel(db: Db, clinic: ClinicProfile, appointmentId: number, now: number): string | undefined {
  const p = paymentForAppointment(db, appointmentId);
  if (!p || p.appointment_id !== appointmentId || p.status !== "paid") return undefined;
  const p0 = getAppointment(db, appointmentId);
  const moving = p0 && upcomingForPatient(db, clinic.id, p0.wa_id, now).some((a) => a.id !== appointmentId && awaitingDeposit(db, a.id));
  return moving
    ? `The ${rupees(p.amount_paise)} advance already paid moves to the new booking automatically. Tell the patient the new time is confirmed and they do not need to pay again (ignore the new booking's payment note).`
    : `The patient had paid a ${rupees(p.amount_paise)} advance. Tell them the clinic team will contact them about it. Do not promise a refund.`;
}

/** True while a slot is held waiting for its deposit. */
export function awaitingDeposit(db: Db, appointmentId: number): boolean {
  const p = paymentForAppointment(db, appointmentId);
  return !!p && p.appointment_id === appointmentId && (p.status === "new" || p.status === "awaiting");
}

async function cancelLinkQuietly(ctx: AppCtx, clinic: ClinicProfile, p: Payment) {
  if (!p.link_id || !ctx.payments) return;
  try {
    await ctx.payments.cancelLink(clinic, p.link_id);
  } catch (err) {
    ctx.log?.(`Could not cancel payment link ${p.link_id}`, err); // it expires on its own anyway
  }
}

async function tell(ctx: AppCtx, clinic: ClinicProfile, waId: string, text: string, now: number) {
  try {
    await ctx.sender.sendText(clinic, waId, text);
    addMessage(ctx.db, clinic.id, waId, "bot", text, now);
  } catch (err) {
    ctx.log?.(`Send failed to ${waId}`, err);
  }
}
