import { describe, expect, it } from "vitest";
import { memberCard } from "./chats/memberCard";
import { asArea, kmBetweenAreas } from "./hyderabadAreas";

describe("area distances", () => {
  it("knows launch areas whatever the casing", () => {
    expect(asArea("  madhapur ")).toBe("Madhapur");
    expect(asArea("Hitech city")).toBe("Hitech City");
    expect(asArea("Secunderabad")).toBeNull();
    expect(asArea(null)).toBeNull();
  });

  it("gives whole km between areas, 0 for the same one, null when unknown", () => {
    expect(kmBetweenAreas("Madhapur", "Madhapur")).toBe(0);
    const near = kmBetweenAreas("Madhapur", "Hitech City")!;
    const far = kmBetweenAreas("Gachibowli", "Ameerpet")!;
    expect(near).toBeGreaterThanOrEqual(1);
    expect(near).toBeLessThan(far);
    expect(far).toBeLessThan(15);
    expect(kmBetweenAreas("Madhapur", "Ameerpet")).toBe(kmBetweenAreas("Ameerpet", "Madhapur"));
    expect(kmBetweenAreas("Madhapur", null)).toBeNull();
    expect(kmBetweenAreas("Nowhere", "Madhapur")).toBeNull();
  });

  it("shows a member's home area on their card, never more", () => {
    const base = {
      id: "u1",
      firstName: "Ravi",
      fullName: "Ravi Kumar",
      dateOfBirth: null,
      socialEnergy: null,
      tableOneLiner: null,
      verificationStatus: "APPROVED",
      interests: [],
    };
    expect(memberCard({ ...base, homeArea: "kondapur" }).from).toBe("Kondapur");
    expect(memberCard({ ...base, homeArea: "Somewhere odd" }).from).toBeNull();
    expect(memberCard(base).from).toBeNull();
  });
});
