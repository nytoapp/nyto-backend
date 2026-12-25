import { describe, expect, it } from "vitest";
import { ageOn, ageRange, energyLabel, memberCard } from "./memberCard";
import { decideSayHi, hiStateFor } from "./sayHi";
import { interestLabel, matchLine, sharedInterests } from "./groupDirectory";

const NOW = new Date("2026-12-12T10:00:00Z");
const born = (iso: string) => new Date(`${iso}T00:00:00Z`);

describe("ageOn", () => {
  it("counts whole years and respects the birthday", () => {
    expect(ageOn(born("1998-12-12"), NOW)).toBe(28);
    expect(ageOn(born("1998-12-13"), NOW)).toBe(27);
  });
});

describe("ageRange", () => {
  it.each([
    ["2007-01-01", "early 20s"], // 19: never "teens"
    ["2005-06-01", "early 20s"], // 21
    ["2001-06-01", "mid 20s"], // 25
    ["1998-06-01", "late 20s"], // 28
    ["1994-06-01", "early 30s"], // 32
    ["1980-06-01", "mid 40s"], // 46
  ])("born %s → %s", (dob, expected) => {
    expect(ageRange(born(dob), NOW)).toBe(expected);
  });

  it("says nothing for minors, absurd dates or no date", () => {
    expect(ageRange(born("2010-01-01"), NOW)).toBeNull();
    expect(ageRange(born("1900-01-01"), NOW)).toBeNull();
    expect(ageRange(null, NOW)).toBeNull();
    expect(ageRange(new Date("nope"), NOW)).toBeNull();
  });
});

describe("memberCard", () => {
  it("shows only what was agreed: first name, tick, energy, one-liner, range, home area", () => {
    const card = memberCard(
      {
        id: "u1",
        firstName: "Priya",
        fullName: "Priya Sharma",
        dateOfBirth: born("1998-06-01"),
        socialEnergy: "extroverted",
        tableOneLiner: "  Will  trade   dessert for  stories  ",
        verificationStatus: "APPROVED",
        interests: ["coffee", "padel", "coffee", "a", "b", "c", "d", "e"],
      },
      NOW,
    );
    expect(card).toEqual({
      id: "u1",
      firstName: "Priya",
      initial: "P",
      verified: true,
      energy: "Extrovert",
      oneLiner: "Will trade dessert for stories",
      ageRange: "late 20s",
      interests: ["coffee", "padel", "a", "b", "c", "d"],
      from: null,
    });
    expect(JSON.stringify(card)).not.toMatch(/Sharma|1998/);
  });

  it("maps unknown energy values to nothing", () => {
    expect(energyLabel("chaotic")).toBeNull();
    expect(energyLabel("Ambiverted")).toBe("Ambivert");
  });
});

describe("say hi", () => {
  const thread = (status: "PENDING" | "ACTIVE" | "DECLINED", by: string) => ({
    status,
    initiatedById: by,
  });

  it("decides what one more hello does", () => {
    expect(decideSayHi(null, "me")).toEqual({ kind: "create" });
    expect(decideSayHi(thread("PENDING", "me"), "me")).toEqual({ kind: "noop" });
    expect(decideSayHi(thread("PENDING", "them"), "me")).toEqual({ kind: "activate", postNote: true });
    expect(decideSayHi(thread("ACTIVE", "them"), "me")).toEqual({ kind: "noop" });
    // Ignored: the sender cannot try again.
    expect(decideSayHi(thread("DECLINED", "me"), "me")).toEqual({ kind: "noop" });
    // I ignored them, then changed my mind.
    expect(decideSayHi(thread("DECLINED", "them"), "me")).toEqual({ kind: "restart" });
  });

  it("keeps an ignored hello looking 'sent' to its sender", () => {
    expect(hiStateFor(thread("DECLINED", "me"), "me")).toBe("sent");
    expect(hiStateFor(thread("DECLINED", "me"), "them")).toBe("none");
    expect(hiStateFor(thread("PENDING", "me"), "them")).toBe("received");
    expect(hiStateFor(thread("ACTIVE", "me"), "them")).toBe("connected");
    expect(hiStateFor(null, "me")).toBe("none");
  });
});

describe("shared interests", () => {
  it("counts each member once and keeps only what two or more share", () => {
    const shared = sharedInterests([
      { interests: ["Live music", "Padel", "live music"] },
      { interests: ["Live Music", "Board games"] },
      { interests: ["Padel", "Live music"] },
      { interests: ["Cooking"] },
    ]);
    expect(shared).toEqual([
      { label: "live music", count: 3 },
      { label: "padel", count: 2 },
    ]);
  });

  it("turns interest ids into words", () => {
    expect(interestLabel("fine_dining")).toBe("fine dining");
    expect(interestLabel("tea_coffee")).toBe("tea & coffee");
    expect(sharedInterests([{ interests: ["street_food"] }, { interests: ["Street_Food"] }])[0].label).toBe("street food");
  });

  it("phrases the match line", () => {
    expect(matchLine({ label: "Padel", count: 3 }, 3)).toBe("All 3 of you are into Padel");
    expect(matchLine({ label: "Padel", count: 2 }, 5)).toBe("2 of you are into Padel");
    expect(matchLine({ label: "Padel", count: 2 }, 2)).toBe("You’re both into Padel");
  });
});
