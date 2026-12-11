import { describe, expect, it } from "vitest";
import { BookingStatus } from "@prisma/client";
import {
  PENDING_PAYMENT_TTL_MS,
  isActivelyHoldingSeat,
  isPendingHoldExpired,
  seatsHoldingCapacity,
} from "./bookingSeats";
import { moneyFor } from "./pricing";
import { generateCheckInCode } from "./checkInCode";

describe("seatsHoldingCapacity", () => {
  const now = new Date("2026-09-03T12:00:00.000Z");

  it("counts confirmed and attended", () => {
    expect(
      seatsHoldingCapacity(
        [
          { seatsBooked: 2, lockedSeats: 0, status: BookingStatus.CONFIRMED },
          { seatsBooked: 1, lockedSeats: 0, status: BookingStatus.ATTENDED },
        ],
        now,
      ),
    ).toBe(3);
  });

  it("counts fresh pending holds only", () => {
    expect(
      seatsHoldingCapacity(
        [
          {
            seatsBooked: 2,
            lockedSeats: 0,
            status: BookingStatus.PENDING_PAYMENT,
            createdAt: new Date(now.getTime() - 5 * 60 * 1000),
          },
          {
            seatsBooked: 3,
            lockedSeats: 0,
            status: BookingStatus.PENDING_PAYMENT,
            createdAt: new Date(now.getTime() - PENDING_PAYMENT_TTL_MS - 1000),
          },
          { seatsBooked: 1, lockedSeats: 0, status: BookingStatus.CANCELLED },
        ],
        now,
      ),
    ).toBe(2);
  });
});

describe("isActivelyHoldingSeat / isPendingHoldExpired", () => {
  const now = new Date("2026-09-03T12:00:00.000Z");

  it("treats expired pending as not holding", () => {
    const expired = {
      seatsBooked: 1,
      lockedSeats: 0,
      status: BookingStatus.PENDING_PAYMENT,
      createdAt: new Date(now.getTime() - PENDING_PAYMENT_TTL_MS - 1),
    };
    expect(isActivelyHoldingSeat(expired, now)).toBe(false);
    expect(isPendingHoldExpired(expired.createdAt, now)).toBe(true);
  });

  it("keeps fresh pending as holding", () => {
    const fresh = {
      seatsBooked: 1,
      lockedSeats: 0,
      status: BookingStatus.PENDING_PAYMENT,
      createdAt: new Date(now.getTime() - 60_000),
    };
    expect(isActivelyHoldingSeat(fresh, now)).toBe(true);
    expect(isPendingHoldExpired(fresh.createdAt, now)).toBe(false);
  });
});

describe("moneyFor", () => {
  it("applies 5% GST", () => {
    expect(moneyFor(1000, 2)).toEqual({
      seatSubtotal: 2000,
      gst: 100,
      total: 2100,
    });
  });
});

describe("generateCheckInCode", () => {
  it("returns fixed length uppercase code", () => {
    const code = generateCheckInCode(8);
    expect(code).toHaveLength(8);
    expect(code).toMatch(/^[A-Z0-9]+$/);
  });
});

describe("locked seats", () => {
  it("hold capacity exactly like booked seats", () => {
    expect(
      seatsHoldingCapacity([
        { seatsBooked: 4, lockedSeats: 2, status: BookingStatus.CONFIRMED },
        { seatsBooked: 3, lockedSeats: 3, status: BookingStatus.CANCELLED },
      ]),
    ).toBe(6);
  });
});
