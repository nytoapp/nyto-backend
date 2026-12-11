/**
 * Money rules for every hold NYTO takes: seats, group offers, the private
 * seat-lock fee and GST. All amounts are whole rupees.
 *
 * The client mirrors `quote()` to update totals as the guest changes their
 * party size, but only the server's quote is charged: it is snapshotted onto
 * the booking / registration when the seats are held (see `snapshotColumns`).
 */

export const GST_RATE = 0.05;

/** Group offers, largest first. A party gets the first one it qualifies for. */
export const GROUP_OFFERS: readonly { minSeats: number; pct: number }[] = [
  { minSeats: 6, pct: 15 },
  { minSeats: 4, pct: 10 },
];

/** Flat fee for closing a table's remaining seats to strangers. */
export const PRIVATE_HOLD_FEE_INR = 200;

/** Largest party one guest can book in a single hold. */
export const MAX_PARTY_SEATS = 8;

export type PriceQuote = {
  unitPrice: number;
  seats: number;
  /** unitPrice × seats, before the group offer. */
  subtotal: number;
  discountPct: number;
  discount: number;
  holdFee: number;
  gst: number;
  total: number;
  /** Legacy alias of `subtotal`, still read by older app builds. */
  seatSubtotal: number;
};

export function groupOfferPct(seats: number): number {
  return GROUP_OFFERS.find((o) => seats >= o.minSeats)?.pct ?? 0;
}

export function quote(opts: {
  unitPrice: number;
  seats: number;
  privateHold?: boolean;
}): PriceQuote {
  const { unitPrice, seats } = opts;
  if (!Number.isInteger(seats) || seats < 1) {
    throw new RangeError(`seats must be a positive integer (got ${seats})`);
  }
  if (unitPrice <= 0) {
    return {
      unitPrice: 0,
      seats,
      subtotal: 0,
      discountPct: 0,
      discount: 0,
      holdFee: 0,
      gst: 0,
      total: 0,
      seatSubtotal: 0,
    };
  }
  const subtotal = unitPrice * seats;
  const discountPct = groupOfferPct(seats);
  const discount = Math.round((subtotal * discountPct) / 100);
  const holdFee = opts.privateHold ? PRIVATE_HOLD_FEE_INR : 0;
  const gst = Math.round((subtotal - discount + holdFee) * GST_RATE);
  return {
    unitPrice,
    seats,
    subtotal,
    discountPct,
    discount,
    holdFee,
    gst,
    total: subtotal - discount + holdFee + gst,
    seatSubtotal: subtotal,
  };
}

/** Columns that persist a quote on a meetup registration. */
export function snapshotColumns(q: PriceQuote) {
  return {
    subtotalAmount: q.subtotal,
    discountPct: q.discountPct,
    discountAmount: q.discount,
    gstAmount: q.gst,
    totalAmount: q.total,
  };
}

/** Columns that persist a quote on a table booking (adds the lock fee). */
export function bookingSnapshotColumns(q: PriceQuote) {
  return { ...snapshotColumns(q), holdFeeAmount: q.holdFee };
}

type Snapshot = {
  subtotalAmount: number | null;
  discountPct: number | null;
  discountAmount: number | null;
  holdFeeAmount?: number | null;
  gstAmount: number | null;
  totalAmount: number | null;
};

/**
 * The quote a hold was made at. Rows from before snapshots existed are
 * re-priced the way they were sold: seats × price + GST, no offer.
 */
export function heldQuote(row: Snapshot, unitPrice: number, seats: number): PriceQuote {
  if (
    row.totalAmount == null ||
    row.subtotalAmount == null ||
    row.gstAmount == null
  ) {
    return legacyQuote(unitPrice, seats);
  }
  return {
    unitPrice,
    seats,
    subtotal: row.subtotalAmount,
    discountPct: row.discountPct ?? 0,
    discount: row.discountAmount ?? 0,
    holdFee: row.holdFeeAmount ?? 0,
    gst: row.gstAmount,
    total: row.totalAmount,
    seatSubtotal: row.subtotalAmount,
  };
}

function legacyQuote(unitPrice: number, seats: number): PriceQuote {
  const subtotal = Math.max(unitPrice, 0) * seats;
  const gst = Math.round(subtotal * GST_RATE);
  return {
    unitPrice,
    seats,
    subtotal,
    discountPct: 0,
    discount: 0,
    holdFee: 0,
    gst,
    total: subtotal + gst,
    seatSubtotal: subtotal,
  };
}

/** @deprecated Pre-offer pricing; use `quote` for new holds. */
export function moneyFor(seatPrice: number, seats: number) {
  const q = legacyQuote(seatPrice, seats);
  return { seatSubtotal: q.subtotal, gst: q.gst, total: q.total };
}
