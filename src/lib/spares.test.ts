import { describe, expect, it } from "vitest";
import { createSpareSchema, distanceKm, pointFromMapsUrl, resolveMapsLink, sortSpares } from "./spares";

describe("distanceKm", () => {
  it("measures Hitech City to Charminar at about 17 km", () => {
    const d = distanceKm({ lat: 17.4474, lng: 78.3762 }, { lat: 17.3616, lng: 78.4747 });
    expect(d).toBeGreaterThan(13);
    expect(d).toBeLessThan(15.5);
  });
  it("is zero for the same point", () => {
    expect(distanceKm({ lat: 17.4, lng: 78.4 }, { lat: 17.4, lng: 78.4 })).toBe(0);
  });
});

describe("pointFromMapsUrl", () => {
  it("prefers the place pin over the camera", () => {
    const url = "https://www.google.com/maps/place/PVR/@17.40,78.40,15z/data=!3m1!4b1!4m6!3m5!3d17.4435!4d78.3772";
    expect(pointFromMapsUrl(url)).toEqual({ lat: 17.4435, lng: 78.3772 });
  });
  it("reads the camera point", () => {
    expect(pointFromMapsUrl("https://www.google.com/maps/@17.4123,78.4456,16z")).toEqual({ lat: 17.4123, lng: 78.4456 });
  });
  it("reads a q= query, encoded or not", () => {
    expect(pointFromMapsUrl("https://maps.google.com/?q=17.385,78.4867")).toEqual({ lat: 17.385, lng: 78.4867 });
    expect(pointFromMapsUrl("https://maps.google.com/?q=17.385%2C78.4867")).toEqual({ lat: 17.385, lng: 78.4867 });
  });
  it("rejects links without a point and 0,0", () => {
    expect(pointFromMapsUrl("https://www.google.com/maps/search/pvr")).toBeNull();
    expect(pointFromMapsUrl("https://www.google.com/maps/@0.0,0.0,3z")).toBeNull();
  });
});

describe("resolveMapsLink", () => {
  const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });

  it("follows a short share link to the place", async () => {
    const fetcher = (async () => redirect("https://www.google.com/maps/place/x/data=!3d17.44!4d78.38")) as unknown as typeof fetch;
    await expect(resolveMapsLink("https://maps.app.goo.gl/abc123", fetcher)).resolves.toEqual({ lat: 17.44, lng: 78.38 });
  });
  it("refuses hosts that are not Google Maps, before fetching", async () => {
    let called = false;
    const fetcher = (async () => {
      called = true;
      return new Response("");
    }) as unknown as typeof fetch;
    await expect(resolveMapsLink("https://evil.example.com/@17.4,78.4", fetcher)).rejects.toThrow(/Google Maps/);
    await expect(resolveMapsLink("http://maps.google.com/?q=17.4,78.4", fetcher)).rejects.toThrow(/Google Maps/);
    expect(called).toBe(false);
  });
  it("refuses a redirect that leaves Google", async () => {
    const fetcher = (async () => redirect("https://internal.local/secret")) as unknown as typeof fetch;
    await expect(resolveMapsLink("https://maps.app.goo.gl/abc", fetcher)).rejects.toThrow(/Google Maps/);
  });
});

describe("createSpareSchema", () => {
  const soon = new Date(Date.now() + 3 * 3600_000).toISOString();
  it("needs seats and a price for a movie", () => {
    expect(createSpareSchema.safeParse({ kind: "MOVIE", title: "Dune", venueName: "PVR", startsAt: soon, spots: 1 }).success).toBe(false);
    expect(
      createSpareSchema.safeParse({
        kind: "MOVIE",
        title: "Dune",
        venueName: "PVR",
        startsAt: soon,
        spots: 1,
        seats: "H12",
        faceValue: 250,
        pricePerSpot: 250,
      }).success,
    ).toBe(true);
  });
  it("lets sports post with a place only, free by default", () => {
    const r = createSpareSchema.safeParse({ kind: "SPORTS", title: "Cricket", venueName: "Gachibowli ground", startsAt: soon, spots: 2 });
    expect(r.success && r.data.pricePerSpot).toBe(0);
  });
  it("treats dining without a price as split the bill", () => {
    const r = createSpareSchema.safeParse({ kind: "DINING", title: "Biryani", venueName: "Paradise", startsAt: soon, spots: 2 });
    expect(r.success && r.data.pricePerSpot).toBeNull();
  });
});

describe("sortSpares", () => {
  it("puts nearest first and unknown distances last, by time", () => {
    const out = sortSpares([
      { id: "a", distanceKm: null, startsAt: "2026-12-25T10:00:00Z" },
      { id: "b", distanceKm: 4.2, startsAt: "2026-12-25T12:00:00Z" },
      { id: "c", distanceKm: 1.1, startsAt: "2026-12-25T15:00:00Z" },
      { id: "d", distanceKm: null, startsAt: "2026-12-25T09:00:00Z" },
    ]);
    expect(out.map((x) => x.id)).toEqual(["c", "b", "d", "a"]);
  });
});
