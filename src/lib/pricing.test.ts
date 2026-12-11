import { describe, expect, it } from "vitest";
import {
  bookingSnapshotColumns,
  groupOfferPct,
  heldQuote,
  moneyFor,
  PRIVATE_HOLD_FEE_INR,
  quote,
} from "./pricing";

describe("groupOfferPct", () => {
  it.each([
    [1, 0],
    [2, 0],
    [3, 0],
    [4, 10],
    [5, 10],
    [6, 15],
    [8, 15],
  ])("%i seats → %i%%", (seats, pct) => {
    expect(groupOfferPct(seats)).toBe(pct);
  });
});

describe("quote", () => {
  it("prices a solo seat with GST and no offer", () => {
    expect(quote({ unitPrice: 1199, seats: 1 })).toMatchObject({
      subtotal: 1199,
      discount: 0,
      holdFee: 0,
      gst: 60,
      total: 1259,
    });
  });

  it("applies 10% to a squad of 4, before GST", () => {
    const q = quote({ unitPrice: 1000, seats: 4 });
    expect(q).toMatchObject({ subtotal: 4000, discountPct: 10, discount: 400, gst: 180, total: 3780 });
  });

  it("applies 15% to a full crew of 6", () => {
    const q = quote({ unitPrice: 1000, seats: 6 });
    expect(q).toMatchObject({ discount: 900, gst: 255, total: 5355 });
  });

  it("adds the private hold fee to the taxable amount", () => {
    const q = quote({ unitPrice: 1000, seats: 4, privateHold: true });
    expect(q.holdFee).toBe(PRIVATE_HOLD_FEE_INR);
    expect(q.gst).toBe(Math.round((4000 - 400 + 200) * 0.05));
    expect(q.total).toBe(4000 - 400 + 200 + q.gst);
  });

  it("charges nothing for free plans, lock or not", () => {
    expect(quote({ unitPrice: 0, seats: 3, privateHold: true }).total).toBe(0);
  });

  it("keeps the legacy seatSubtotal alias in step", () => {
    const q = quote({ unitPrice: 350, seats: 5 });
    expect(q.seatSubtotal).toBe(q.subtotal);
  });

  it("rejects a non-positive or fractional seat count", () => {
    expect(() => quote({ unitPrice: 100, seats: 0 })).toThrow(RangeError);
    expect(() => quote({ unitPrice: 100, seats: 1.5 })).toThrow(RangeError);
  });

  it("totals always add up", () => {
    for (let seats = 1; seats <= 8; seats++) {
      for (const unitPrice of [1, 99, 349, 1199, 4999]) {
        for (const privateHold of [false, true]) {
          const q = quote({ unitPrice, seats, privateHold });
          expect(q.total).toBe(q.subtotal - q.discount + q.holdFee + q.gst);
          expect(q.total).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe("heldQuote", () => {
  it("returns the snapshot taken at hold time, even if the price changed since", () => {
    const snap = bookingSnapshotColumns(quote({ unitPrice: 1000, seats: 4, privateHold: true }));
    const q = heldQuote(snap, 5000, 4);
    expect(q.total).toBe(snap.totalAmount);
    expect(q.holdFee).toBe(PRIVATE_HOLD_FEE_INR);
    expect(q.discountPct).toBe(10);
  });

  it("re-prices pre-snapshot rows the old way: no offer", () => {
    const empty = {
      subtotalAmount: null,
      discountPct: null,
      discountAmount: null,
      holdFeeAmount: null,
      gstAmount: null,
      totalAmount: null,
    };
    expect(heldQuote(empty, 1000, 4).total).toBe(moneyFor(1000, 4).total);
    expect(heldQuote(empty, 1000, 4).discount).toBe(0);
  });
});
