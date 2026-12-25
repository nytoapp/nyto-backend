import type { DietaryPreference, PlanAudience, PlanHostType, PlanMode } from "@prisma/client";

/** The place a plan happens at, when it has a venue page. */
export interface PlanVenueRef {
  id: string;
  name: string;
  area: string | null;
}

/** Explore categories. Values are stable API identifiers. */
export const PLAN_CATEGORIES = [
  "dining",
  "sports",
  "movies",
  "art",
  "games",
  "music",
  "work",
] as const;
export type PlanCategory = (typeof PLAN_CATEGORIES)[number];

/** Which inventory a plan comes from. Bookings still go through each source's own flow. */
export type PlanSource = "table" | "meetup";

export type PlanSection = "instant" | "open" | "comingSoon";

/**
 * One plan, normalised from either a SupperTable or a Meetup. The feed
 * logic only ever works on this shape, so it can be tested without a
 * database.
 */
export interface PlanRecord {
  id: string;
  source: PlanSource;
  category: PlanCategory;
  hostType: PlanHostType;
  audience: PlanAudience;
  title: string;
  subtitle: string | null;
  startsAt: Date;
  bookingOpensAt: Date | null;
  city: string;
  area: string | null;
  venueName: string;
  lat: number | null;
  lng: number | null;
  coverImageUrl: string | null;
  /** Price per spot in minor-free INR, before GST. 0 = free. */
  price: number;
  priceUnit: "seat" | "pass";
  paymentNote: string | null;
  capacity: number;
  taken: number;
  minGuests: number;
  /** First initials of confirmed guests, for the avatar stack. */
  guestInitials: string[];
  community: { id: string; name: string } | null;
  /** SEATS: book now. FIND_COMPANY: free; match first, book together later. */
  mode: PlanMode;
  /** First name of the member who hosts it (member-hosted plans only). */
  hostName: string | null;
  /**
   * How a guest may book: "open" = solo, duo or squad; "couple" = exactly one
   * couple (Couples tables); "solo" = one seat only (Singles tables).
   */
  partyStyle: PartyStyle;
  /** Whether a group may close the remaining seats (Weekly / Women-Led tables). */
  privateLockable: boolean;
  venue: PlanVenueRef | null;
  /** Food served. Null = not stated (or no food). */
  dietary: DietaryPreference | null;
}

export type PartyStyle = "open" | "couple" | "solo";

/** The booking choices a guest is offered for one plan, right now. */
export interface PartyOptionsDto {
  style: PartyStyle;
  /** Largest party bookable now (never more than the spots left). */
  maxSeats: number;
  canLockPrivately: boolean;
  privateHoldFee: number;
  /** Group offers in force: a party of at least minSeats gets pct off. */
  groupOffers: { minSeats: number; pct: number }[];
}

export type DayFilter = "today" | "next3" | "weekend";
export type PriceFilter = "free" | "under500" | "500to1000" | "over1000";

export interface ExploreFilters {
  category?: PlanCategory;
  area?: string;
  day?: DayFilter;
  price?: PriceFilter;
  audience?: PlanAudience;
  hostType?: PlanHostType;
  /** Free-text search; every word must appear in the plan (title, venue, area, host…). */
  q?: string;
}

/** Public card shape (JSON). Dates are ISO strings. */
export interface PlanCardDto {
  id: string;
  source: PlanSource;
  category: PlanCategory;
  hostType: PlanHostType;
  audience: PlanAudience;
  title: string;
  subtitle: string | null;
  startsAt: string;
  bookingOpensAt: string | null;
  city: string;
  area: string | null;
  venueName: string;
  location: { lat: number; lng: number } | null;
  coverImageUrl: string | null;
  price: number;
  priceUnit: "seat" | "pass";
  paymentNote: string | null;
  capacity: number;
  taken: number;
  spotsLeft: number;
  minGuests: number;
  guestInitials: string[];
  community: { id: string; name: string } | null;
  mode: PlanMode;
  hostName: string | null;
  party: PartyOptionsDto;
  venue: PlanVenueRef | null;
  dietary: DietaryPreference | null;
  /** The signed-in viewer hosts this plan: the app shows "You're hosting", not Book. */
  hostedByMe?: boolean;
}

export interface ExploreFeedDto {
  city: string;
  generatedAt: string;
  instant: PlanCardDto[];
  open: PlanCardDto[];
  comingSoon: PlanCardDto[];
  /**
   * One standout plan shown above the sections, only while browsing with no
   * filters or search. It is not repeated in its section.
   */
  featured: PlanCardDto | null;
  /**
   * Plans in the categories the viewer's interests point to (signed in,
   * browsing only). May repeat cards from the sections, like a curated row.
   */
  forYou: PlanCardDto[];
}
