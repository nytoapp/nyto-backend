import { type DietaryPreference, PlanMode } from "@prisma/client";
import { PLAN_CATEGORIES, type PlanCategory } from "../explore/types";

/**
 * Pure rules for "Host a plan". No database access, so every limit here is
 * unit-tested directly and the app can show the same numbers it is held to.
 */

export type HostTier = "member" | "organizer";

export interface TierLimits {
  minSpots: number;
  maxSpots: number;
  /** Highest price per spot, INR before GST. */
  maxPrice: number;
  /** Plans this host may have live (published, not yet started) at once. */
  maxLivePlans: number;
  modes: readonly PlanMode[];
  poster: boolean;
}

export const TIER_LIMITS: Readonly<Record<HostTier, TierLimits>> = {
  member: {
    minSpots: 2,
    maxSpots: 8,
    maxPrice: 3000,
    maxLivePlans: 3,
    modes: [PlanMode.FIND_COMPANY, PlanMode.SEATS],
    poster: true,
  },
  organizer: {
    minSpots: 15,
    maxSpots: 150,
    maxPrice: 10000,
    maxLivePlans: 20,
    modes: [PlanMode.FIND_COMPANY, PlanMode.SEATS],
    poster: true,
  },
};

/** A plan must start at least this far ahead, so people have time to join. */
export const MIN_LEAD_MS = 2 * 3_600_000;
/** ...and no further ahead than this. */
export const MAX_LEAD_MS = 30 * 86_400_000;
export const MAX_DURATION_MS = 12 * 3_600_000;

export const HOSTABLE_CATEGORIES: readonly PlanCategory[] = PLAN_CATEGORIES;

export interface HostPlanInput {
  title: string;
  description?: string | null;
  category: PlanCategory;
  mode: PlanMode;
  area: string;
  venueName: string;
  startsAt: Date;
  endsAt?: Date | null;
  spots: number;
  price: number;
  coverImageUrl?: string | null;
  dietary?: DietaryPreference | null;
}

export interface RuleViolation {
  field: keyof HostPlanInput | "tier";
  message: string;
}

/**
 * Every reason this plan cannot be published by a host of [tier], in field
 * order. Empty means it may go live.
 */
export function checkHostPlan(
  input: HostPlanInput,
  tier: HostTier,
  liveCount: number,
  now: Date,
): RuleViolation[] {
  const limits = TIER_LIMITS[tier];
  const out: RuleViolation[] = [];
  const lead = input.startsAt.getTime() - now.getTime();

  if (liveCount >= limits.maxLivePlans) {
    out.push({ field: "tier", message: `You can have ${limits.maxLivePlans} live plans at a time.` });
  }
  if (!limits.modes.includes(input.mode)) {
    out.push({ field: "mode", message: "This plan type isn't available to you yet." });
  }
  // A member can't know a restaurant's price per seat: their tables split the bill.
  if (tier === "member" && input.category === "dining" && input.mode === PlanMode.SEATS) {
    out.push({ field: "mode", message: "Member tables split the bill. Pick Split the bill." });
  }
  if (lead < MIN_LEAD_MS) {
    out.push({ field: "startsAt", message: "Pick a time at least 2 hours from now." });
  } else if (lead > MAX_LEAD_MS) {
    out.push({ field: "startsAt", message: "Plans can be posted up to 30 days ahead." });
  }
  if (input.endsAt) {
    const length = input.endsAt.getTime() - input.startsAt.getTime();
    if (length <= 0 || length > MAX_DURATION_MS) {
      out.push({ field: "endsAt", message: "End time must be after the start, within 12 hours." });
    }
  }
  if (input.spots < limits.minSpots || input.spots > limits.maxSpots) {
    out.push({ field: "spots", message: `Choose ${limits.minSpots}–${limits.maxSpots} spots.` });
  }
  if (input.mode === PlanMode.FIND_COMPANY && input.price !== 0) {
    out.push({ field: "price", message: "Find Company plans are free to join." });
  } else if (input.price < 0 || input.price > limits.maxPrice) {
    out.push({ field: "price", message: `Price per spot can be ₹0–₹${limits.maxPrice}.` });
  }
  if (input.coverImageUrl && !limits.poster) {
    out.push({ field: "coverImageUrl", message: "Posters are for organizers." });
  }
  return out;
}

/**
 * Photos bundled in the app for plans without a poster, a few per category.
 * The first is the category default; hosts rotate through the rest so their
 * plans don't all look the same on Explore.
 */
export const DEFAULT_COVERS: Readonly<Record<PlanCategory, readonly string[]>> = {
  dining: ["dining_supper", "dining_platter", "dining_cocktails"],
  sports: ["sports_badminton", "sports_stadium"],
  movies: ["movies_cinema", "movies_indie"],
  art: ["art_studio"],
  games: ["board_games"],
  music: ["music_live"],
  work: ["work_cafe"],
} as const satisfies Record<PlanCategory, readonly string[]>;

/**
 * The bundled cover for a host's next plan in `category`, given how many
 * plans they have already posted in it (`seed`).
 */
export function defaultCover(category: PlanCategory, seed = 0): string {
  const pool = DEFAULT_COVERS[category];
  const key = pool[Math.abs(Math.trunc(seed)) % pool.length];
  return `asset://explore/${key}.jpg`;
}

/** The smallest crowd that makes the plan happen: half the spots, at least 2. */
export function minGuestsFor(spots: number): number {
  return Math.max(2, Math.ceil(spots / 2));
}
