import { describe, expect, it } from "vitest";
import { sortHosted, type HostedPlan } from "./passes";

const plan = (id: string, startsAt: string, phase: HostedPlan["phase"]): HostedPlan => ({
  planId: id,
  title: id,
  category: "dining",
  coverImageUrl: null,
  startsAt,
  status: "PUBLISHED",
  phase,
  sold: 0,
  capacity: 4,
});

describe("sortHosted", () => {
  it("puts the live plan first, then the soonest upcoming, then the latest past", () => {
    const sorted = sortHosted([
      plan("old", "2026-12-01T10:00:00Z", "ENDED"),
      plan("later", "2026-12-20T10:00:00Z", "UPCOMING"),
      plan("older", "2026-11-01T10:00:00Z", "ENDED"),
      plan("now", "2026-12-16T14:30:00Z", "LIVE"),
      plan("next", "2026-12-17T10:00:00Z", "UPCOMING"),
    ]);
    expect(sorted.map((p) => p.planId)).toEqual(["now", "next", "later", "old", "older"]);
  });
});
