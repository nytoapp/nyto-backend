/**
 * What a guest gets back for cancelling, the same for tables and meetups:
 *
 *   more than 24 hours before the start  → 100% refund
 *   3 to 24 hours before                  →  50% refund
 *   under 3 hours before, or started      →  cannot cancel (seat stays held)
 *
 * An unpaid hold can always be released. The Manage sheet shows these exact
 * terms before the guest confirms, and the cancel uses the same function, so
 * what was shown is what is paid.
 */
export const FULL_REFUND_HOURS = 24;
export const NO_CANCEL_HOURS = 3;
export const HALF_REFUND_PCT = 50;

const HOUR_MS = 60 * 60 * 1000;

export type CancelTier = "FULL" | "HALF" | "LOCKED";

export type CancelTerms = {
  tier: CancelTier;
  allowed: boolean;
  refundPct: number;
  /** Rupees back for [paid]; whole rupees, rounded down in the guest's favour never above paid. */
  refundAmount: number;
  /** Until this moment the refund is 100%. */
  fullRefundUntil: string;
  /** From this moment cancelling is closed. */
  cancelClosesAt: string;
};

export function cancelTerms(input: {
  startsAt: Date;
  /** Rupees captured; 0 for free plans and unpaid holds. */
  paid: number;
  now?: Date;
}): CancelTerms {
  const now = input.now ?? new Date();
  const fullUntil = new Date(input.startsAt.getTime() - FULL_REFUND_HOURS * HOUR_MS);
  const closesAt = new Date(input.startsAt.getTime() - NO_CANCEL_HOURS * HOUR_MS);
  const paid = Math.max(0, Math.floor(input.paid));

  const tier: CancelTier = now < fullUntil ? "FULL" : now < closesAt ? "HALF" : "LOCKED";
  const refundPct = tier === "FULL" ? 100 : tier === "HALF" ? HALF_REFUND_PCT : 0;
  return {
    tier,
    allowed: tier !== "LOCKED",
    refundPct,
    // Half of an odd amount rounds up: the guest gets the extra rupee.
    refundAmount: Math.min(paid, Math.ceil((paid * refundPct) / 100)),
    fullRefundUntil: fullUntil.toISOString(),
    cancelClosesAt: closesAt.toISOString(),
  };
}

export function lockedMessage(): string {
  return `Plans can't be cancelled in the last ${NO_CANCEL_HOURS} hours. If something's come up, contact NYTO support.`;
}
