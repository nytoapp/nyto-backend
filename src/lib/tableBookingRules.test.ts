import { BookingType, NytoTableType } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  assertBookingAllowed,
  classifyGender,
  matchingTransparency,
} from "./tableBookingRules";

describe("classifyGender", () => {
  it("maps common woman labels", () => {
    expect(classifyGender("Woman")).toBe("WOMAN");
    expect(classifyGender("female")).toBe("WOMAN");
  });
  it("maps common man labels", () => {
    expect(classifyGender("Man")).toBe("MAN");
  });
  it("does not invent identity for other values", () => {
    expect(classifyGender("prefer not to say")).toBe("OTHER");
    expect(classifyGender(null)).toBe("OTHER");
  });
});

describe("assertBookingAllowed", () => {
  it("allows weekly solo", () => {
    expect(() =>
      assertBookingAllowed({
        tableType: NytoTableType.WEEKLY,
        bookingType: BookingType.SOLO,
        seatsBooked: 1,
        seatsLeft: 6,
        capacity: 6,
      }),
    ).not.toThrow();
  });

  it("rejects women-led for men", () => {
    expect(() =>
      assertBookingAllowed({
        tableType: NytoTableType.WOMEN_LED,
        bookingType: BookingType.SOLO,
        seatsBooked: 1,
        seatsLeft: 6,
        capacity: 6,
        userGender: "Man",
      }),
    ).toThrow(/women/i);
  });

  it("lets a squad take the whole table", () => {
    expect(() =>
      assertBookingAllowed({
        tableType: NytoTableType.WOMEN_LED,
        bookingType: BookingType.GROUP,
        seatsBooked: 6,
        seatsLeft: 6,
        capacity: 6,
        userGender: "Woman",
      }),
    ).not.toThrow();
  });

  it("caps a squad at the table size", () => {
    expect(() => assertBookingAllowed({ tableType: NytoTableType.WEEKLY, bookingType: BookingType.GROUP, seatsBooked: 7, seatsLeft: 8, capacity: 6 })).toThrow(/2 to 6/);
  });

  describe("private lock", () => {
    it("is allowed for a group on an empty Weekly table", () => {
      expect(() => assertBookingAllowed({ tableType: NytoTableType.WEEKLY, bookingType: BookingType.GROUP, seatsLeft: 6, capacity: 6, seatsBooked: 4, lockRemaining: true, othersHolding: 0 })).not.toThrow();
    });
    it("is refused once a stranger has joined", () => {
      expect(() => assertBookingAllowed({ tableType: NytoTableType.WEEKLY, bookingType: BookingType.GROUP, capacity: 6, seatsBooked: 3, seatsLeft: 5, lockRemaining: true, othersHolding: 1 })).toThrow(/already joined/);
    });
    it("is refused for a solo guest", () => {
      expect(() =>
        assertBookingAllowed({ tableType: NytoTableType.WEEKLY, bookingType: BookingType.SOLO, seatsBooked: 1, seatsLeft: 6, capacity: 6, lockRemaining: true }),
      ).toThrow(/group/);
    });
    it("is refused when the group already fills the table", () => {
      expect(() => assertBookingAllowed({ tableType: NytoTableType.WEEKLY, bookingType: BookingType.GROUP, seatsLeft: 6, capacity: 6, seatsBooked: 6, lockRemaining: true, othersHolding: 0 })).toThrow(/fills/);
    });
    it("is refused on Couples tables", () => {
      expect(() =>
        assertBookingAllowed({ tableType: NytoTableType.COUPLES, bookingType: BookingType.COUPLE, seatsBooked: 2, seatsLeft: 6, capacity: 6, lockRemaining: true }),
      ).toThrow(/private/);
    });
  });

  it("requires couple bookings of 2 seats", () => {
    expect(() =>
      assertBookingAllowed({
        tableType: NytoTableType.COUPLES,
        bookingType: BookingType.COUPLE,
        seatsBooked: 1,
        seatsLeft: 6,
        capacity: 6,
      }),
    ).toThrow(/2 seats/);
  });

  it("rejects singles group booking", () => {
    expect(() =>
      assertBookingAllowed({
        tableType: NytoTableType.SINGLES,
        bookingType: BookingType.GROUP,
        seatsBooked: 2,
        seatsLeft: 6,
        capacity: 6,
        userGender: "Woman",
      }),
    ).toThrow(/solo/i);
  });

  it("blocks a 4th woman on singles", () => {
    expect(() =>
      assertBookingAllowed({
        tableType: NytoTableType.SINGLES,
        bookingType: BookingType.SOLO,
        seatsBooked: 1,
        seatsLeft: 3,
        capacity: 6,
        userGender: "Woman",
        womenHolding: 3,
        menHolding: 0,
      }),
    ).toThrow(/3 women/);
  });
});

describe("matchingTransparency", () => {
  it("uses inclusive copy for singles", () => {
    expect(matchingTransparency(NytoTableType.SINGLES)).toMatch(/welcomes/i);
  });
});
