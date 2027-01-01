import { languageFor, messages } from "./i18n.js";
import type { ClinicProfile } from "./clinic.js";
import {
  type Appointment, type Db, type Payment, addMessage, expiredHolds, getAppointment, getPatient, insertPayment, paymentByLink,
  paymentForAppointment, reusableDeposit, setAppointmentStatus, updatePayment, upcomingForPatient,
} from "./db.js";
import type { AppCtx } from "./handler.js";
import { queueHandover, queueText, raiseHandover, sendQueued } from "./notifications.js";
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
    let link;
    try {
      if (!ctx.payments) throw new Error("no payment gateway on this server");
      link = await ctx.payments.createLink(clinic, {
        amountPaise: p.amount_paise,
        expiresAt: p.hold_until,
        referenceId: `appt-${appt.id}-pay-${p.id}`,
        description: `Advance for ${appt.patient_name}, ${friendly(appt.date, appt.time)}, ${clinic.name}`.slice(0, 2000),
        customer: { name: patient?.name || appt.patient_name, contact: `+${appt.wa_id}` },
        notes: { clinic_id: clinic.id, appointment_id: String(appt.id) },
      });
    } catch (err) {
      // The booking stands without a deposit rather than losing the patient.
      updatePayment(ctx.db, p.id, now, { status: "failed" });
      addMessage(ctx.db, clinic.id, appt.wa_id, "system",
        `The payment link for appointment #${appt.id} could not be created, so it was kept without a deposit.`, now);
      ctx.log?.(`Payment link failed for appointment ${appt.id}`, err);
      continue;
    }
    const minutes = Math.max(1, Math.floor((p.hold_until - now) / MIN));
    const amount = rupees(p.amount_paise);
    const text = messages(languageFor(clinic.languages, patient?.language)).depositHold(minutes, amount, link.shortUrl, clinic.payments.note);
    const id = ctx.db.transaction(() => {
      updatePayment(ctx.db, p.id, now, { status: "awaiting", link_id: link.id, short_url: link.shortUrl });
      return queueText(ctx.db, clinic.id, appt.wa_id, text, now);
    })();
    await sendQueued(ctx, [id], now);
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
    if (!clinic) continue;
    const ids = ctx.db.transaction(() => {
      // A signed payment may have arrived while a previous link was being cancelled.
      const current = paymentForAppointment(ctx.db, p.appointment_id);
      if (current?.id !== p.id || current.status !== p.status) return [];
      updatePayment(ctx.db, p.id, now, { status: "expired" });
      const appt = getAppointment(ctx.db, p.appointment_id);
      if (!appt || (appt.status !== "booked" && appt.status !== "confirmed")) return [];
      setAppointmentStatus(ctx.db, appt.id, "cancelled");
      const when = friendly(appt.date, appt.time);
      return [queueText(ctx.db, clinic.id, p.wa_id, msgsFor(ctx, clinic, p.wa_id).depositReleased(when), now)];
    })();
    if (ids.length) await Promise.all([cancelLinkQuietly(ctx, clinic, p), sendQueued(ctx, ids, now)]);
  }
}

/** Razorpay says a payment link was paid. Safe to call more than once for the same link. */
export async function handlePaid(ctx: AppCtx, clinic: ClinicProfile, linkId: string, razorpayPaymentId: string, now: number) {
  const ids = recordPaid(ctx, clinic, linkId, razorpayPaymentId, now);
  if (ids) await sendQueued(ctx, ids, now);
}

// The payment itself is the durable duplicate marker. Commit both the booking
// change and all notifications in one transaction before acknowledging Razorpay.
export function recordPaid(ctx: AppCtx, clinic: ClinicProfile, linkId: string, paymentId: string, now: number) {
  return ctx.db.transaction(() => {
    const p = paymentByLink(ctx.db, clinic.id, linkId);
    if (!p) return undefined;
    if (p.status === "paid" || p.status === "refund_due") return [];
    return applyPayment(ctx, clinic, p, paymentId, now);
  })();
}

function applyPayment(ctx: AppCtx, clinic: ClinicProfile, p: Payment, razorpayPaymentId: string, now: number) {
  const wasHeld = p.status === "new" || p.status === "awaiting";
  const appt = getAppointment(ctx.db, p.appointment_id);
  const active = appt && (appt.status === "booked" || appt.status === "confirmed");
  updatePayment(ctx.db, p.id, now, {
    status: wasHeld && active ? "paid" : "refund_due", paid_at: now, razorpay_payment_id: razorpayPaymentId || null,
  });
  const amount = rupees(p.amount_paise);
  if (wasHeld && active) {
    setAppointmentStatus(ctx.db, appt.id, "confirmed");
    return [queueText(ctx.db, clinic.id, p.wa_id, msgsFor(ctx, clinic, p.wa_id).paidConfirmed(amount, friendly(appt.date, appt.time)), now)];
  }
  // Paid after the slot was released, or after staff skipped the deposit or the visit was cancelled.
  const ids = queueHandover(ctx.db, clinic, p.wa_id, "unanswered",
    `Paid ${amount} after the slot${appt ? ` (${friendly(appt.date, appt.time)})` : ""} was released or cancelled. Rebook the patient, or refund in Razorpay.`, now);
  return [...ids, queueText(ctx.db, clinic.id, p.wa_id, msgsFor(ctx, clinic, p.wa_id).paidTooLate(amount), now)];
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

/** Fixed messages in this patient's language. */
function msgsFor(ctx: AppCtx, clinic: ClinicProfile, waId: string) {
  return messages(languageFor(clinic.languages, getPatient(ctx.db, clinic.id, waId)?.language));
}
