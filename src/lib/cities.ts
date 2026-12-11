import { HYDERABAD_AREAS, LAUNCH_CITY } from "./hyderabadAreas";

/**
 * Cities in the city switcher. Only live cities take bookings; the rest
 * show "Coming soon" so the switcher already has its final shape.
 */
export interface CityDto {
  name: string;
  country: string;
  currency: string;
  live: boolean;
  areas: readonly string[];
}

export const CITIES: readonly CityDto[] = [
  { name: LAUNCH_CITY, country: "India", currency: "INR", live: true, areas: HYDERABAD_AREAS },
  { name: "Bengaluru", country: "India", currency: "INR", live: false, areas: [] },
  { name: "Atlanta", country: "USA", currency: "USD", live: false, areas: [] },
  { name: "London", country: "UK", currency: "GBP", live: false, areas: [] },
  { name: "Dubai", country: "UAE", currency: "AED", live: false, areas: [] },
];
