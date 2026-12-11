import { describe, expect, it } from "vitest";
import { doorState } from "./manage";

describe("doorState", () => {
  const start = new Date("2026-12-20T14:00:00Z");
  const at = (h: number) => new Date(start.getTime() + h * 3_600_000);

  it("opens 2 hours before and closes 6 hours after the start", () => {
    expect(doorState(start, at(-2.5))).toBe("notYet");
    expect(doorState(start, at(-2))).toBe("open");
    expect(doorState(start, at(0))).toBe("open");
    expect(doorState(start, at(6))).toBe("open");
    expect(doorState(start, at(6.1))).toBe("closed");
  });
});
