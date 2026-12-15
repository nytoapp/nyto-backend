import { describe, expect, it } from "vitest";
import { categoriesForInterests } from "./interests";

describe("categoriesForInterests", () => {
  it("ranks categories by how many interests point to them, then by picking order", () => {
    expect(categoriesForInterests(["chess", "biryani", "brunch", "jazz"])).toEqual(["dining", "games", "music"]);
  });

  it("ignores interests that say nothing about plans, and unknown ids", () => {
    expect(categoriesForInterests(["pets", "astrology", "not_a_thing"])).toEqual([]);
    expect(categoriesForInterests([])).toEqual([]);
  });

  it("is forgiving about case and spaces", () => {
    expect(categoriesForInterests([" Board_Games "])).toEqual(["games"]);
  });
});
