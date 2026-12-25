import type { HyderabadArea } from "../hyderabadAreas";
import { distanceKm, type Point } from "../spares";

/** A cinema hosts can pick for a Movies plan. */
export interface Cinema {
  id: string;
  name: string;
  /** Mall or street, shown under the name. */
  place: string;
  area: HyderabadArea;
  lat: number;
  lng: number;
}

/**
 * Hyderabad cinemas in NYTO's areas, kept by hand so the Movies flow costs
 * nothing to run. Hosts can still type any other cinema.
 */
export const HYDERABAD_CINEMAS: readonly Cinema[] = [
  { id: "amb-gachibowli", name: "AMB Cinemas", place: "Sarath City Capital Mall", area: "Gachibowli", lat: 17.4581, lng: 78.3639 },
  { id: "pvr-inorbit", name: "PVR Inorbit", place: "Inorbit Mall, Hitech City", area: "Madhapur", lat: 17.4346, lng: 78.3867 },
  { id: "pvr-preston", name: "PVR Preston Prime", place: "Preston Prime Mall", area: "Gachibowli", lat: 17.44, lng: 78.364 },
  { id: "inox-gvk", name: "INOX GVK One", place: "GVK One Mall", area: "Banjara Hills", lat: 17.4197, lng: 78.4487 },
  { id: "aaa-ameerpet", name: "AAA Cinemas", place: "Ameerpet Metro", area: "Ameerpet", lat: 17.4373, lng: 78.4485 },
];

export type CinemaView = Cinema & { distanceKm: number | null };

/** Cinemas nearest first when we know where the member is, else by name. */
export function cinemasNear(from: Point | null): CinemaView[] {
  const rows = HYDERABAD_CINEMAS.map((c) => ({
    ...c,
    distanceKm: from ? Math.round(distanceKm(from, c) * 10) / 10 : null,
  }));
  return rows.sort((a, b) =>
    a.distanceKm != null && b.distanceKm != null ? a.distanceKm - b.distanceKm : a.name.localeCompare(b.name),
  );
}
