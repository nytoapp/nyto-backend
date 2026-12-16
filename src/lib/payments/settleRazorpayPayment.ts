import {
  BookingStatus,
  MeetupRegistrationStatus,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  type Payment,
} from "@prisma/client";
import { AppError } from "../../middleware/errorHandler";
import { captureBookingPayment } from "../captureBookingPayment";
import { captureMeetupPayment } from "../meetupLifecycle";
import { claimAndRefundPayment } from "../paymentRefund";
import { prisma } from "../prisma";
import {
  assertRazorpayPaymentMatchesOrder,
  refundRazorpayPayment,
} from "../razorpay";

/** What a Razorpay order was created for. */
export type PaymentTarget =
  | { kind: "booking"; id: string }
  | { kind: "meetup"; id: string };

export type SettleOutcome =
  | { outcome: "captured"; alreadyCaptured: boolean }
  | { outcome: "refunded"; reason: string };

/**
 * The one path by which a genuine Razorpay payment becomes a seat.
 *
 * Callers must first prove the payment is genuine: the checkout signature
 * (confirm route) or the webhook signature. This function then
 *
 *  1. ties the payment to the order stored on *this* booking/registration, so
 *     one payment can never confirm a second booking;
 *  2. checks with Razorpay that the payment belongs to that order, is for the
 *     amount the order was created for, and is captured (capturing it if it
 *     was only authorized);
 *  3. confirms the seat; and
 *  4. if the seat can no longer be given (hold expired, plan cancelled, plan
 *     full, already paid by another payment), refunds the money in full
 *     instead of keeping it.
 *
 * Safe to call more than once for the same payment (confirm and webhook race):
 * a second call returns the first call's result.
 */
export async function settleRazorpayPayment(opts: {
  target: PaymentTarget;
  orderId: string;
  paymentId: string;
  method?: PaymentMethod;
  /** When set, the booking/registration must belong to this user. */
  userId?: string;
}): Promise<SettleOutcome> {
  const owner = await loadOwner(opts.target);
  if (!owner) throw new AppError("Booking not found", 404);
  if (opts.userId && owner.userId !== opts.userId) {
    throw new AppError("Forbidden", 403);
  }

  const stored = owner.payment;
  const refMatches =
    stored?.providerRef === opts.orderId || stored?.providerRef === opts.paymentId;
  if (!stored || !refMatches) {
    throw new AppError("Order mismatch — create a new payment order", 409);
  }

  // Already settled by an earlier call for this very payment.
  if (stored.providerRef === opts.paymentId) {
    if (stored.status === PaymentStatus.CAPTURED) {
      return { outcome: "captured", alreadyCaptured: true };
    }
    if (stored.status === PaymentStatus.REFUNDED) {
      return { outcome: "refunded", reason: "already_refunded" };
    }
  }

  let snapshot: Awaited<ReturnType<typeof assertRazorpayPaymentMatchesOrder>>;
  try {
    snapshot = await assertRazorpayPaymentMatchesOrder({
      orderId: opts.orderId,
      paymentId: opts.paymentId,
      expectedAmountInr: stored.amount,
    });
  } catch (err) {
    throw new AppError(
      err instanceof Error ? err.message : "Razorpay payment mismatch",
      400,
    );
  }

  const capture = {
    userId: owner.userId,
    provider: PaymentProvider.RAZORPAY,
    providerRef: opts.paymentId,
    method: opts.method ?? toPaymentMethod(snapshot.method),
  };

  try {
    const result =
      opts.target.kind === "booking"
        ? await captureBookingPayment({ bookingId: opts.target.id, ...capture })
        : await captureMeetupPayment({ registrationId: opts.target.id, ...capture });
    return { outcome: "captured", alreadyCaptured: result.alreadyCaptured };
  } catch (err) {
    // Not found / not yours are caller errors, not "seat unavailable".
    if (!(err instanceof AppError) || err.statusCode === 403 || err.statusCode === 404) {
      throw err;
    }
    await refundUnusablePayment(opts.target, opts.paymentId, stored.amount, err.message);
    return { outcome: "refunded", reason: err.message };
  }
}

type Owner = { userId: string; paid: boolean; payment: Payment | null };

async function loadOwner(target: PaymentTarget): Promise<Owner | null> {
  if (target.kind === "booking") {
    const b = await prisma.booking.findUnique({
      where: { id: target.id },
      select: { userId: true, status: true, payment: true },
    });
    return b && {
      userId: b.userId,
      paid: b.status === BookingStatus.CONFIRMED || b.status === BookingStatus.ATTENDED,
      payment: b.payment,
    };
  }
  const r = await prisma.meetupRegistration.findUnique({
    where: { id: target.id },
    select: { userId: true, status: true, payment: true },
  });
  return r && {
    userId: r.userId,
    paid:
      r.status === MeetupRegistrationStatus.CONFIRMED ||
      r.status === MeetupRegistrationStatus.ATTENDED,
    payment: r.payment,
  };
}

/**
 * Give back a captured payment that could not become a seat.
 *
 * If the booking is already paid by a different payment (the guest paid
 * twice), its ledger row belongs to that first payment and must not be
 * touched: the duplicate is refunded straight at Razorpay. Otherwise the row
 * records this payment as captured and is then refunded through the normal
 * claim-then-refund path, so a retry can never refund twice.
 */
async function refundUnusablePayment(
  target: PaymentTarget,
  paymentId: string,
  amount: number,
  reason: string,
): Promise<void> {
  const owner = await loadOwner(target);
  if (!owner?.payment) return;

  if (owner.paid && owner.payment.providerRef !== paymentId) {
    console.warn(`Refunding duplicate payment ${paymentId}: ${reason}`);
    await refundRazorpayPayment({ paymentId, amountInr: amount });
    return;
  }

  const recorded = await prisma.payment.update({
    where: { id: owner.payment.id },
    data: {
      status: PaymentStatus.CAPTURED,
      provider: PaymentProvider.RAZORPAY,
      providerRef: paymentId,
      capturedAt: new Date(),
      refundAmount: null,
      refundedAt: null,
    },
  });
  console.warn(`Auto-refunding payment ${paymentId}: ${reason}`);
  await claimAndRefundPayment(recorded);
}

/** Shown when a payment arrived after the seat could no longer be given. */
export const PAYMENT_REFUNDED_MESSAGE =
  "Your spot was no longer held, so we’ve refunded the full amount. It reaches your account in 5–7 working days. Please book again.";

/** Pure: Razorpay’s method name to ours. Wallets and netbanking aren’t tracked separately yet. */
export function toPaymentMethod(raw: string | undefined): PaymentMethod {
  switch ((raw ?? "").toLowerCase()) {
    case "upi":
      return PaymentMethod.UPI;
    case "card":
      return PaymentMethod.CARD;
    default:
      return PaymentMethod.UNKNOWN;
  }
}
