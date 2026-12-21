import { describe, expect, it } from "vitest";
import { buildPassport, type MetRow, type StampRow } from "./passport";

const stamp = (id: string, category: string, day: number, area: string | null): StampRow => ({
  id,
  source: "meetup",
  title: `Plan ${id}`,
  category,
  startsAt: new Date(Date.UTC(2026, 11, day, 12)),
  area,
  coverImageUrl: null,
});
const met = (userId: string, firstName: string | null, day: number): MetRow => ({
  userId,
  firstName,
  startsAt: new Date(Date.UTC(2026, 11, day, 12)),
});

describe("plan passport", () => {
  it("stamps newest first, with places and categories", () => {
    const p = buildPassport(
      [stamp("a", "dining", 3, "Madhapur"), stamp("b", "sports", 9, "Gachibowli"), stamp("c", "dining", 6, "Madhapur")],
      [],
      "me",
    );
    expect(p.stamps.map((s) => s.id)).toEqual(["b", "c", "a"]);
    expect(p.areas).toEqual(["Gachibowli", "Madhapur"]);
    expect(p.categories).toEqual([
      { category: "dining", count: 2 },
      { category: "sports", count: 1 },
    ]);
  });

  it("counts each person met once, never the member, and shares initials only", () => {
    const p = buildPassport(
      [stamp("a", "dining", 3, null)],
      [met("u1", "ravi", 3), met("u2", "Ananya", 9), met("u1", "ravi", 9), met("me", "Me", 9), met("u3", null, 1)],
      "me",
    );
    expect(p.peopleMet).toBe(3);
    expect(p.metInitials).toEqual(["A", "R"]);
    expect(JSON.stringify(p)).not.toContain("Ananya");
    expect(JSON.stringify(p)).not.toContain("u2");
  });

  it("is empty but well-formed for a new member", () => {
    expect(buildPassport([], [], "me")).toEqual({ stamps: [], areas: [], categories: [], peopleMet: 0, metInitials: [] });
  });
});
