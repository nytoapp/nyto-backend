import { describe, expect, it } from "vitest";
import { buildExploreFeed, isListable, matchesFilters, sectionOf, partyOptions } from "./feed";
import type { PlanRecord } from "./types";

// Thursday 10 Dec 2026, 12:00 IST (06:30 UTC).
const NOW = new Date("2026-12-10T06:30:00Z");
const ist = (iso: string) => new Date(`${iso}+05:30`);

function plan(overrides: Partial<PlanRecord> = {}): PlanRecord {
  return {
    id: "p1",
    source: "meetup",
    category: "dining",
    hostType: "NYTO_ORIGINAL",
    audience: "OPEN",
    title: "Supper Club",
    subtitle: null,
    startsAt: ist("2026-12-10T20:00:00"),
    bookingOpensAt: null,
    city: "Hyderabad",
    area: "Jubilee Hills",
    venueName: "Olive Courtyard",
    lat: 17.43,
    lng: 78.41,
    coverImageUrl: null,
    price: 1199,
    priceUnit: "seat",
    paymentNote: null,
    capacity: 6,
    taken: 4,
    minGuests: 4,
    guestInitials: ["R", "A"],
    community: null,
    mode: "SEATS",
    hostName: null,
    partyStyle: "open",
    privateLockable: false,
    ...overrides,
  };
}

describe("sectionOf", () => {
  it("puts tonight's plans in instant", () => {
    expect(sectionOf(plan(), NOW)).toBe("instant");
  });

  it("uses the local (IST) date, not UTC", () => {
    // 00:30 IST on 11 Dec is still 10 Dec in UTC — must count as tomorrow.
    expect(sectionOf(plan({ startsAt: ist("2026-12-11T00:30:00") }), NOW)).toBe("open");
  });

  it("puts future days in open", () => {
    expect(sectionOf(plan({ startsAt: ist("2026-12-12T19:30:00") }), NOW)).toBe("open");
  });

  it("puts plans whose booking hasn't opened in comingSoon, even if tonight", () => {
    expect(sectionOf(plan({ bookingOpensAt: ist("2026-12-10T18:00:00") }), NOW)).toBe("comingSoon");
  });
});

describe("isListable", () => {
  it("drops past and full plans", () => {
    expect(isListable(plan({ startsAt: ist("2026-12-10T09:00:00") }), NOW)).toBe(false);
    expect(isListable(plan({ taken: 6 }), NOW)).toBe(false);
    expect(isListable(plan(), NOW)).toBe(true);
  });
});

describe("matchesFilters", () => {
  it("filters by category, area, audience and host", () => {
    expect(matchesFilters(plan(), { category: "sports" }, NOW)).toBe(false);
    expect(matchesFilters(plan(), { area: "Gachibowli" }, NOW)).toBe(false);
    expect(matchesFilters(plan(), { audience: "WOMEN_LED" }, NOW)).toBe(false);
    expect(matchesFilters(plan(), { hostType: "VENUE" }, NOW)).toBe(false);
    expect(matchesFilters(plan(), { category: "dining", area: "Jubilee Hills" }, NOW)).toBe(true);
  });

  it.each([
    ["free", 0, true],
    ["free", 350, false],
    ["under500", 399, true],
    ["under500", 0, false],
    ["500to1000", 500, true],
    ["500to1000", 1000, true],
    ["over1000", 1000, false],
    ["over1000", 1199, true],
  ] as const)("price %s with ₹%i → %s", (price, value, expected) => {
    expect(matchesFilters(plan({ price: value }), { price }, NOW)).toBe(expected);
  });

  it("day: today / next 3 days / weekend", () => {
    const fri = plan({ startsAt: ist("2026-12-11T19:30:00") });
    const sat = plan({ startsAt: ist("2026-12-12T19:30:00") });
    const nextSat = plan({ startsAt: ist("2026-12-19T19:30:00") });
    expect(matchesFilters(plan(), { day: "today" }, NOW)).toBe(true);
    expect(matchesFilters(fri, { day: "today" }, NOW)).toBe(false);
    expect(matchesFilters(fri, { day: "next3" }, NOW)).toBe(true);
    expect(matchesFilters(fri, { day: "weekend" }, NOW)).toBe(false);
    expect(matchesFilters(sat, { day: "weekend" }, NOW)).toBe(true);
    expect(matchesFilters(nextSat, { day: "weekend" }, NOW)).toBe(false);
  });
});

describe("buildExploreFeed", () => {
  it("sections, filters and orders plans", () => {
    const feed = buildExploreFeed(
      [
        plan({ id: "late", startsAt: ist("2026-12-10T22:00:00") }),
        plan({ id: "early", startsAt: ist("2026-12-10T19:00:00") }),
        plan({ id: "sat", startsAt: ist("2026-12-12T19:00:00") }),
        plan({ id: "soonB", startsAt: ist("2026-12-19T19:00:00"), bookingOpensAt: ist("2026-12-16T09:00:00") }),
        plan({ id: "soonA", startsAt: ist("2026-12-14T19:00:00"), bookingOpensAt: ist("2026-12-11T09:00:00") }),
        plan({ id: "full", taken: 6 }),
      ],
      {},
      { city: "Hyderabad", now: NOW },
    );
    expect(feed.instant.map((p) => p.id)).toEqual(["early", "late"]);
    expect(feed.open.map((p) => p.id)).toEqual(["sat"]);
    expect(feed.comingSoon.map((p) => p.id)).toEqual(["soonA", "soonB"]);
  });

  it("serialises cards with spotsLeft and location", () => {
    const [card] = buildExploreFeed([plan()], {}, { city: "Hyderabad", now: NOW }).instant;
    expect(card).toMatchObject({ spotsLeft: 2, location: { lat: 17.43, lng: 78.41 } });
    expect(card!.startsAt).toBe("2026-12-10T14:30:00.000Z");
  });
});

describe("partyOptions", () => {
  it("offers solo/duo/squad up to the spots left", () => {
    expect(partyOptions(plan({ capacity: 6, taken: 2 }))).toMatchObject({ style: "open", maxSeats: 4 });
  });

  it("caps a big meetup at the party limit", () => {
    expect(partyOptions(plan({ capacity: 150, taken: 10 })).maxSeats).toBe(8);
  });

  it("offers a private lock only on an empty, lockable, paid table", () => {
    expect(partyOptions(plan({ privateLockable: true, taken: 0 })).canLockPrivately).toBe(true);
    expect(partyOptions(plan({ privateLockable: true, taken: 1 })).canLockPrivately).toBe(false);
    expect(partyOptions(plan({ privateLockable: true, taken: 0, price: 0 })).canLockPrivately).toBe(false);
    expect(partyOptions(plan({ privateLockable: false, taken: 0 })).canLockPrivately).toBe(false);
  });

  it("books a couple as exactly 2, and never when only 1 seat is left", () => {
    expect(partyOptions(plan({ partyStyle: "couple", capacity: 6, taken: 2 })).maxSeats).toBe(2);
    expect(partyOptions(plan({ partyStyle: "couple", capacity: 6, taken: 5 })).maxSeats).toBe(0);
  });

  it("has no group offers on free plans", () => {
    expect(partyOptions(plan({ price: 0 })).groupOffers).toEqual([]);
    expect(partyOptions(plan()).groupOffers.length).toBeGreaterThan(0);
  });
});
