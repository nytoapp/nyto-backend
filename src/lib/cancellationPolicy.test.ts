import { describe, expect, it } from "vitest";
import { cancelTerms } from "./cancellationPolicy";
import { reliabilityPct } from "./passes";

const START = new Date("2026-12-20T14:30:00Z");
const hoursBefore = (h: number) => new Date(START.getTime() - h * 3_600_000);

describe("cancelTerms", () => {
  it.each([
    [48, "FULL", 100, 1199],
    [24.01, "FULL", 100, 1199],
    [24, "HALF", 50, 600], // the 24h boundary belongs to the half tier
    [5, "HALF", 50, 600], // 599.5 rounds up in the guest's favour
    [3, "LOCKED", 0, 0],
    [1, "LOCKED", 0, 0],
    [-2, "LOCKED", 0, 0],
  ])("%s hours before → %s, %s%% = ₹%s", (h, tier, pct, amount) => {
    const t = cancelTerms({ startsAt: START, paid: 1199, now: hoursBefore(h) });
    expect(t).toMatchObject({ tier, refundPct: pct, refundAmount: amount, allowed: tier !== "LOCKED" });
  });

  it("treats free plans as cancellable with nothing to refund", () => {
    expect(cancelTerms({ startsAt: START, paid: 0, now: hoursBefore(10) })).toMatchObject({
      allowed: true,
      refundAmount: 0,
    });
  });

  it("states the deadlines it used", () => {
    const t = cancelTerms({ startsAt: START, paid: 100, now: hoursBefore(48) });
    expect(t.fullRefundUntil).toBe("2026-12-19T14:30:00.000Z");
    expect(t.cancelClosesAt).toBe("2026-12-20T11:30:00.000Z");
  });
});

describe("reliabilityPct", () => {
  it("stays hidden until three plans are finished", () => {
    expect(reliabilityPct(2, 0)).toBeNull();
    expect(reliabilityPct(3, 0)).toBe(100);
    expect(reliabilityPct(9, 1)).toBe(90);
    expect(reliabilityPct(1, 2)).toBe(33);
  });
});
