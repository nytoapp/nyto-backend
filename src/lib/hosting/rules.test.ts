import { PlanMode } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { showUpPct } from "../clubs";
import { checkHostPlan, DEFAULT_COVERS, defaultCover, minGuestsFor, type HostPlanInput } from "./rules";

const NOW = new Date("2026-12-12T10:00:00Z");
const HOUR = 3_600_000;

function plan(over: Partial<HostPlanInput> = {}): HostPlanInput {
  return {
    title: "Sunday padel",
    category: "sports",
    mode: PlanMode.SEATS,
    area: "Kondapur",
    venueName: "Smash Court",
    startsAt: new Date(NOW.getTime() + 24 * HOUR),
    spots: 4,
    price: 400,
    ...over,
  };
}

const fields = (p: HostPlanInput, tier: "member" | "organizer" = "member", live = 0) =>
  checkHostPlan(p, tier, live, NOW).map((v) => v.field);

describe("checkHostPlan", () => {
  it("accepts a normal member plan", () => {
    expect(fields(plan())).toEqual([]);
  });

  it("holds members to 2â€“8 spots and organizers to 15â€“150", () => {
    expect(fields(plan({ spots: 1 }))).toEqual(["spots"]);
    expect(fields(plan({ spots: 9 }))).toEqual(["spots"]);
    expect(fields(plan({ spots: 8 }))).toEqual([]);
    expect(fields(plan({ spots: 8 }), "organizer")).toEqual(["spots"]);
    expect(fields(plan({ spots: 150 }), "organizer")).toEqual([]);
    expect(fields(plan({ spots: 151 }), "organizer")).toEqual(["spots"]);
  });

  it("keeps Find Company plans free", () => {
    expect(fields(plan({ mode: PlanMode.FIND_COMPANY, price: 0 }))).toEqual([]);
    expect(fields(plan({ mode: PlanMode.FIND_COMPANY, price: 100 }))).toEqual(["price"]);
  });

  it("needs a start between 2 hours and 30 days ahead", () => {
    expect(fields(plan({ startsAt: new Date(NOW.getTime() + HOUR) }))).toEqual(["startsAt"]);
    expect(fields(plan({ startsAt: new Date(NOW.getTime() + 31 * 24 * HOUR) }))).toEqual(["startsAt"]);
  });

  it("rejects an end before the start or over 12 hours later", () => {
    const startsAt = new Date(NOW.getTime() + 24 * HOUR);
    expect(fields(plan({ startsAt, endsAt: startsAt }))).toEqual(["endsAt"]);
    expect(fields(plan({ startsAt, endsAt: new Date(startsAt.getTime() + 13 * HOUR) }))).toEqual(["endsAt"]);
  });

  it("lets every host add their own photo", () => {
    const p = plan({ spots: 20, coverImageUrl: "https://img.test/a.jpg" });
    expect(fields(p, "organizer")).toEqual([]);
    expect(fields({ ...p, spots: 4 })).toEqual([]);
  });

  it("makes member dining tables split the bill", () => {
    expect(fields(plan({ category: "dining", mode: PlanMode.SEATS, price: 500 }))).toContain("mode");
    expect(fields(plan({ category: "dining", mode: PlanMode.SEATS, price: 500, spots: 20 }), "organizer")).toEqual([]);
  });

  it("caps how many plans a host has live", () => {
    expect(fields(plan(), "member", 3)).toEqual(["tier"]);
    expect(fields(plan(), "member", 2)).toEqual([]);
  });
});

describe("minGuestsFor", () => {
  it("is half the spots, never below 2", () => {
    expect(minGuestsFor(2)).toBe(2);
    expect(minGuestsFor(3)).toBe(2);
    expect(minGuestsFor(8)).toBe(4);
    expect(minGuestsFor(150)).toBe(75);
  });
});

describe("showUpPct", () => {
  it("stays hidden until 5 finished guests", () => {
    expect(showUpPct(4, 0)).toBeNull();
    expect(showUpPct(4, 1)).toBe(80);
    expect(showUpPct(49, 1)).toBe(98);
  });
});

describe("defaultCover", () => {
  it("starts with the category default and rotates through its photos", () => {
    expect(defaultCover("dining")).toBe("asset://explore/dining_supper.jpg");
    expect(defaultCover("dining", 1)).toBe("asset://explore/dining_platter.jpg");
    expect(defaultCover("dining", 3)).toBe("asset://explore/dining_supper.jpg");
  });

  it("always returns a bundled photo, even for one-photo categories or odd seeds", () => {
    expect(defaultCover("games", 7)).toBe("asset://explore/board_games.jpg");
    expect(defaultCover("sports", -1)).toBe("asset://explore/sports_stadium.jpg");
    for (const [category, pool] of Object.entries(DEFAULT_COVERS)) {
      expect(pool.length).toBeGreaterThan(0);
      expect(defaultCover(category as keyof typeof DEFAULT_COVERS, 2.6)).toMatch(/^asset:\/\/explore\/[a-z0-9_]+\.jpg$/);
    }
  });
});
