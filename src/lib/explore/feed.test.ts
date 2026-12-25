import { describe, expect, it } from "vitest";
import { buildExploreFeed, fitsFreeTimes, isListable, markHostedByViewer, matchesFilters, matchesSearch, pickFeatured, pickForYou, searchTerms, sectionOf, partyOptions } from "./feed";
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
    venue: null,
    dietary: null,
    ...overrides,
  };
}

describe("sectionOf", () => {
  it("puts today's plans in instant", () => {
    expect(sectionOf(plan(), NOW)).toBe("instant");
  });

  it("uses the local (IST) date, not UTC", () => {
    // 00:30 IST on 11 Dec is still 10 Dec in UTC — must count as tomorrow.
    expect(sectionOf(plan({ startsAt: ist("2026-12-11T00:30:00") }), NOW)).toBe("open");
  });

  it("puts future days in open", () => {
    expect(sectionOf(plan({ startsAt: ist("2026-12-12T19:30:00") }), NOW)).toBe("open");
  });

  it("puts plans whose booking hasn't opened in comingSoon, even if today", () => {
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

describe("markHostedByViewer", () => {
  const feed = () =>
    buildExploreFeed(
      [plan({ id: "mine" }), plan({ id: "theirs" }), plan({ id: "mine", source: "table" })],
      {},
      { city: "Hyderabad", now: NOW },
    );
  const all = (f: ReturnType<typeof feed>) => [...f.instant, ...f.open, ...f.comingSoon];

  it("flags only the viewer's own meetups", () => {
    const marked = all(markHostedByViewer(feed(), new Set(["mine"])));
    expect(marked.filter((c) => c.hostedByMe).map((c) => `${c.source}:${c.id}`)).toEqual(["meetup:mine"]);
  });

  it("never recommends the viewer's own plans", () => {
    const f = buildExploreFeed([plan({ id: "mine", category: "games" }), plan({ id: "theirs", category: "games" })], {}, {
      city: "Hyderabad",
      now: NOW,
      interests: ["games"],
    });
    const marked = markHostedByViewer(f, new Set(["mine"]));
    expect(marked.forYou.map((c) => c.id)).not.toContain("mine");
    expect(marked.featured?.id).not.toBe("mine");
  });

  it("leaves the feed untouched for guests and non-hosts", () => {
    const f = feed();
    expect(markHostedByViewer(f, new Set())).toBe(f);
  });
});

describe("search", () => {
  it("needs every word, in any order and case, across title, venue, area and category", () => {
    const p = plan({ title: "Catan & Coffee", venueName: "Café Roastery", area: "Kondapur", category: "games" });
    expect(matchesSearch(p, searchTerms("roastery CATAN"))).toBe(true);
    expect(matchesSearch(p, searchTerms("cafe board games"))).toBe(true);
    expect(matchesSearch(p, searchTerms("catan gachibowli"))).toBe(false);
  });

  it("ignores stray letters and punctuation", () => {
    expect(searchTerms("  a , !! ")).toEqual([]);
    expect(matchesSearch(plan(), searchTerms("a"))).toBe(true);
  });

  it("narrows the feed and drops the curated extras", () => {
    const feed = buildExploreFeed(
      [plan({ id: "a", title: "Padel doubles", category: "sports", coverImageUrl: "x" }), plan({ id: "b", coverImageUrl: "x" })],
      { q: "padel" },
      { city: "Hyderabad", now: NOW, interests: ["dining"] },
    );
    expect([...feed.instant, ...feed.open].map((c) => c.id)).toEqual(["a"]);
    expect(feed.featured).toBeNull();
    expect(feed.forYou).toEqual([]);
  });
});

describe("featured", () => {
  it("prefers fuller, sooner plans by NYTO, clubs or venues, with a photo", () => {
    const quiet = plan({ id: "quiet", taken: 1, coverImageUrl: "x" });
    const busy = plan({ id: "busy", hostType: "COMMUNITY", taken: 5, coverImageUrl: "x" });
    const member = plan({ id: "member", hostType: "MEMBER", taken: 5, coverImageUrl: "x" });
    const noPhoto = plan({ id: "nophoto", taken: 5 });
    expect(pickFeatured([quiet, busy, member, noPhoto], NOW)?.id).toBe("busy");
    expect(pickFeatured([member, noPhoto], NOW)).toBeNull();
  });

  it("is shown once: never repeated in its section", () => {
    const feed = buildExploreFeed([plan({ id: "star", coverImageUrl: "x" }), plan({ id: "other" })], {}, { city: "Hyderabad", now: NOW });
    expect(feed.featured?.id).toBe("star");
    expect([...feed.instant, ...feed.open].map((c) => c.id)).toEqual(["other"]);
  });
});

describe("for you", () => {
  const dining = plan({ id: "dine", category: "dining" });
  const games = plan({ id: "game", category: "games", startsAt: ist("2026-12-11T18:00:00") });
  const music = plan({ id: "gig", category: "music" });

  it("orders by the viewer's strongest category first and leaves out the rest", () => {
    expect(pickForYou([dining, games, music], ["games", "dining"], null).map((p) => p.id)).toEqual(["game", "dine"]);
  });

  it("is empty without interests, and never repeats the featured plan", () => {
    expect(pickForYou([dining], [], null)).toEqual([]);
    expect(pickForYou([dining, games], ["dining", "games"], dining).map((p) => p.id)).toEqual(["game"]);
  });
});

describe("free times", () => {
  // Mon 21 Dec 2026, IST. Saturday is the 26th.
  const istOn = (day: number, hh: number) => new Date(Date.UTC(2026, 11, day, hh, 0) - 330 * 60_000);

  it("reads the local clock across the whole day", () => {
    expect(fitsFreeTimes(istOn(22, 7), ["morning"])).toBe(true);
    expect(fitsFreeTimes(istOn(22, 14), ["afternoon"])).toBe(true);
    expect(fitsFreeTimes(istOn(22, 20), ["evening"])).toBe(true);
    expect(fitsFreeTimes(istOn(22, 20), ["morning", "afternoon"])).toBe(false);
    expect(fitsFreeTimes(istOn(26, 10), ["weekend"])).toBe(true);
    expect(fitsFreeTimes(istOn(22, 10), ["weekend"])).toBe(false);
  });

  it("puts plans at the member's free times first in For you", () => {
    const dinner = plan({ id: "dinner", category: "dining", startsAt: istOn(22, 20) });
    const brunch = plan({ id: "brunch", category: "dining", startsAt: istOn(26, 10) });
    const quiz = plan({ id: "quiz", category: "games", startsAt: istOn(22, 14) });
    const picked = pickForYou([dinner, brunch, quiz], ["dining", "games"], null, ["weekend"]);
    expect(picked.map((p) => p.id)).toEqual(["brunch", "dinner", "quiz"]);
    expect(pickForYou([dinner, brunch, quiz], ["dining", "games"], null).map((p) => p.id)).toEqual(["dinner", "brunch", "quiz"]);
  });
});

describe("menuCourses", () => {
  it("splits a menu into one course per non-empty line", async () => {
    const { menuCourses } = await import("./repository");
    expect(menuCourses("Rasam\r\n\n  Paneer tikka  \nPhirni")).toEqual(["Rasam", "Paneer tikka", "Phirni"]);
    expect(menuCourses(null)).toEqual([]);
  });
});
