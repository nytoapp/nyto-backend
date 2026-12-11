import { describe, expect, it } from "vitest";
import { istAt, nextWeekday, tonight } from "./exploreDemo";

const ist = (iso: string) => new Date(`${iso}+05:30`);
// Thursday 10 Dec 2026, 12:00 IST.
const NOON_THU = ist("2026-12-10T12:00:00");

describe("demo date helpers", () => {
  it("istAt returns IST wall-clock times", () => {
    expect(istAt(NOON_THU, 0, "20:00")).toEqual(ist("2026-12-10T20:00:00"));
    expect(istAt(NOON_THU, 2, "08:30")).toEqual(ist("2026-12-12T08:30:00"));
  });

  it("istAt handles the UTC/IST date boundary", () => {
    // 01:00 IST on Fri is still Thu in UTC.
    const lateNight = ist("2026-12-11T01:00:00");
    expect(istAt(lateNight, 0, "20:00")).toEqual(ist("2026-12-11T20:00:00"));
  });

  it("tonight keeps the requested time when it is over an hour away", () => {
    expect(tonight(NOON_THU, "20:00")).toEqual(ist("2026-12-10T20:00:00"));
  });

  it("tonight moves to the next half hour at least 90 minutes out", () => {
    expect(tonight(ist("2026-12-10T19:40:00"), "20:00")).toEqual(ist("2026-12-10T21:30:00"));
  });

  it("nextWeekday finds the coming day and respects minDays", () => {
    expect(nextWeekday(NOON_THU, 6, "19:30")).toEqual(ist("2026-12-12T19:30:00")); // Sat
    expect(nextWeekday(NOON_THU, 4, "19:30")).toEqual(ist("2026-12-17T19:30:00")); // next Thu
    expect(nextWeekday(NOON_THU, 6, "21:00", 7)).toEqual(ist("2026-12-19T21:00:00"));
  });
});
