import crypto from "crypto";
import Razorpay from "razorpay";
import { env } from "../config/env";
import { AppError } from "../middleware/errorHandler";

export function isRazorpayConfigured(): boolean {
  return Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);
}

/** True when KEY_ID is a Razorpay test key (`rzp_test_…`). */
export function isRazorpayTestMode(): boolean {
  return Boolean(env.RAZORPAY_KEY_ID?.startsWith("rzp_test_"));
}

/**
 * Synthetic E2E confirm ids — not real PSP payments. Refund API will fail;
 * ledger-only (or STUB rewrite in tests) is required.
 */
export function isSyntheticRazorpayPaymentRef(
  providerRef: string | null | undefined,
): boolean {
  return Boolean(providerRef?.startsWith("pay_e2e_"));
}

export function paymentMode(): "razorpay" | "stub" {
  return isRazorpayConfigured() ? "razorpay" : "stub";
}

let client: Razorpay | null = null;

export function getRazorpay(): Razorpay {
  if (!isRazorpayConfigured()) {
    throw new Error("Razorpay is not configured");
  }
  if (!client) {
    client = new Razorpay({
      key_id: env.RAZORPAY_KEY_ID!,
      key_secret: env.RAZORPAY_KEY_SECRET!,
    });
  }
  return client;
}

/** Amount in INR rupees → paise for Razorpay. */
export function inrToPaise(rupees: number): number {
  return Math.round(rupees * 100);
}

export async function createRazorpayOrder(opts: {
  amountInr: number;
  receipt: string;
  notes?: Record<string, string>;
}) {
  const rz = getRazorpay();
  try {
    return await rz.orders.create({
      amount: inrToPaise(opts.amountInr),
      currency: "INR",
      receipt: opts.receipt.slice(0, 40),
      notes: opts.notes,
    });
  } catch (err) {
    // Razorpay rejects with { statusCode, error }. Log the detail for us,
    // give the guest a message they can act on.
    console.error("Razorpay order failed", err);
    throw new AppError(
      "Payments aren’t available right now. Your spot is still held, so try again in a few minutes.",
      502,
    );
  }
}

/**
 * Razorpay checkout success payload signature:
 * HMAC_SHA256(orderId + "|" + paymentId, key_secret)
 */
export function verifyRazorpayPaymentSignature(opts: {
  orderId: string;
  paymentId: string;
  signature: string;
}): boolean {
  if (!env.RAZORPAY_KEY_SECRET) return false;
  const body = `${opts.orderId}|${opts.paymentId}`;
  const expected = crypto
    .createHmac("sha256", env.RAZORPAY_KEY_SECRET)
    .update(body)
    .digest("hex");
  try {
    return crypto.timingSafeEqual(
      Buffer.from(expected, "utf8"),
      Buffer.from(opts.signature, "utf8"),
    );
  } catch {
    return false;
  }
}

/** Full (or partial) refund against a captured Razorpay payment id (`pay_…`). */
export async function refundRazorpayPayment(opts: {
  paymentId: string;
  amountInr?: number;
}): Promise<{ id: string }> {
  const rz = getRazorpay();
  const amount =
    opts.amountInr != null ? inrToPaise(opts.amountInr) : undefined;
  const refund = (await rz.payments.refund(opts.paymentId, {
    ...(amount != null ? { amount } : {}),
  })) as { id: string };
  return { id: String(refund.id) };
}

export type RazorpayPaymentSnapshot = {
  id: string;
  orderId: string;
  amountPaise: number;
  currency: string;
  status: string;
  /** How the guest paid, as Razorpay reports it ("upi", "card", "netbanking"...). */
  method: string;
};

/** Fetch payment from Razorpay and normalize fields we reconcile against. */
export async function fetchRazorpayPayment(
  paymentId: string,
): Promise<RazorpayPaymentSnapshot> {
  const rz = getRazorpay();
  const payment = (await rz.payments.fetch(paymentId)) as {
    id?: string;
    order_id?: string;
    amount?: number | string;
    currency?: string;
    status?: string;
    method?: string;
  };
  return {
    id: String(payment.id ?? paymentId),
    orderId: String(payment.order_id ?? ""),
    amountPaise: Number(payment.amount ?? 0),
    currency: String(payment.currency ?? "INR"),
    status: String(payment.status ?? ""),
    method: String(payment.method ?? ""),
  };
}

/**
 * After HMAC verify, confirm the payment exists at Razorpay, belongs to the
 * order, and matches the booking total (paise).
 */
export async function assertRazorpayPaymentMatchesOrder(opts: {
  orderId: string;
  paymentId: string;
  expectedAmountInr: number;
}): Promise<RazorpayPaymentSnapshot> {
  const payment = await fetchRazorpayPayment(opts.paymentId);
  if (payment.orderId !== opts.orderId) {
    throw new Error("Razorpay payment does not belong to this order");
  }
  const expectedPaise = inrToPaise(opts.expectedAmountInr);
  if (payment.amountPaise !== expectedPaise) {
    throw new Error(
      `Razorpay amount mismatch (got ${payment.amountPaise}, expected ${expectedPaise})`,
    );
  }
  const status = payment.status.toLowerCase();
  if (status === "authorized") {
    // Auto-capture is off or still pending: an authorization alone is not
    // money in the bank and lapses after a few days. Capture it now.
    return captureRazorpayPayment(payment);
  }
  if (status !== "captured") {
    throw new Error(`Razorpay payment status is ${payment.status}`);
  }
  return payment;
}

/** Capture an authorized payment for its full amount. */
async function captureRazorpayPayment(
  payment: RazorpayPaymentSnapshot,
): Promise<RazorpayPaymentSnapshot> {
  const rz = getRazorpay();
  try {
    await rz.payments.capture(payment.id, payment.amountPaise, payment.currency);
  } catch (err) {
    const message = err instanceof Error ? err.message : JSON.stringify(err);
    // A parallel confirm or the webhook may have captured it first.
    if (!/already been captured/i.test(message)) {
      throw new Error(`Razorpay capture failed: ${message}`);
    }
  }
  return { ...payment, status: "captured" };
}
