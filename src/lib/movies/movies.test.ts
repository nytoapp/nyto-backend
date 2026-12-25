import { describe, expect, it } from "vitest";
import { cinemasNear, HYDERABAD_CINEMAS } from "./cinemas";
import { toFilm } from "./nowShowing";
import { HYDERABAD_AREAS } from "../hyderabadAreas";

describe("cinemasNear", () => {
  it("puts the nearest cinema first", () => {
    const nearInorbit = { lat: 17.435, lng: 78.387 };
    const out = cinemasNear(nearInorbit);
    expect(out[0].id).toBe("pvr-inorbit");
    expect(out[0].distanceKm).toBeLessThan(1);
  });

  it("sorts by name without a location", () => {
    const out = cinemasNear(null);
    expect(out.every((c) => c.distanceKm === null)).toBe(true);
    expect(out.map((c) => c.name)).toEqual([...out.map((c) => c.name)].sort((a, b) => a.localeCompare(b)));
  });

  it("only lists cinemas in areas hosts can pick", () => {
    for (const c of HYDERABAD_CINEMAS) expect(HYDERABAD_AREAS).toContain(c.area);
  });
});

describe("toFilm", () => {
  it("maps a TMDB row to a film with a poster url", () => {
    const f = toFilm({ id: 7, title: "Dune", poster_path: "/a.jpg", original_language: "en", release_date: "2026-12-01" });
    expect(f).toEqual({ id: 7, title: "Dune", poster: "https://image.tmdb.org/t/p/w342/a.jpg", language: "EN", releaseDate: "2026-12-01" });
  });
});
