import { describe, expect, it } from "vitest";
import { categoryFrom } from "./repository";

describe("categoryFrom", () => {
  it("uses an exact category first", () => {
    expect(categoryFrom("movies", "Sunday brunch")).toBe("movies");
  });
  it("falls back to the title when the category is free text", () => {
    expect(categoryFrom("City", "Old city evening walk")).toBe("sports");
    expect(categoryFrom(null, "Classic Film Club")).toBe("movies");
  });
  it("does not match words inside other words", () => {
    expect(categoryFrom("Sunday brunch")).toBe("dining");
    expect(categoryFrom("Networking dinner")).toBe("dining");
    expect(categoryFrom("What's alive this week")).toBe("dining");
  });
  it("defaults to dining when nothing matches", () => {
    expect(categoryFrom("", "Meet new people")).toBe("dining");
  });
});
