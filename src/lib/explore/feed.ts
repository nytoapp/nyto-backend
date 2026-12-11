import type {
  ExploreFeedDto,
  ExploreFilters,
  PartyOptionsDto,
  PlanCardDto,
  PlanRecord,
  PlanSection,
} from "./types";
import { GROUP_OFFERS, MAX_PARTY_SEATS, PRIVATE_HOLD_FEE_INR } from "../pricing";

/**
 * Pure Explore feed logic: sectioning, filtering and ordering.
 * No I/O, so all of it is unit-tested in feed.test.ts.
 */

const DEFAULT_TIME_ZONE = "Asia/Kolkata";

/** Calendar date (YYYY-MM-DD) of [d] in [timeZone]. */
export function localDate(d: Date, timeZone = DEFAULT_TIME_ZONE): string {
  return d.toLocaleDateString("en-CA", { timeZone });
}

function localWeekday(d: Date, timeZone: string): number {
  const name = d.toLocaleDateString("en-US", { weekday: "short", timeZone });
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(name);
}

/** Whole calendar days between two local dates (b − a). */
function dayDiff(a: string, b: string): number {
  const toUtc = (s: string) => {
    const [y, m, d] = s.split("-").map(Number);
    return Date.UTC(y!, m! - 1, d!);
  };
  return Math.round((toUtc(b) - toUtc(a)) / 86_400_000);
}

/**
 * - comingSoon: booking hasn't opened yet.
 * - instant: starts later today (local time) and can be booked now.
 * - open: everything else that is bookable.
 */
export function sectionOf(
  plan: PlanRecord,
  now: Date,
  timeZone = DEFAULT_TIME_ZONE,
): PlanSection {
  if (plan.bookingOpensAt && plan.bookingOpensAt > now) return "comingSoon";
  if (localDate(plan.startsAt, timeZone) === localDate(now, timeZone)) {
    return "instant";
  }
  return "open";
}

export function matchesFilters(
  plan: PlanRecord,
  f: ExploreFilters,
  now: Date,
  timeZone = DEFAULT_TIME_ZONE,
): boolean {
  if (f.category && plan.category !== f.category) return false;
  if (f.area && plan.area !== f.area) return false;
  if (f.audience && plan.audience !== f.audience) return false;
  if (f.hostType && plan.hostType !== f.hostType) return false;

  if (f.price) {
    const p = plan.price;
    const ok =
      f.price === "free" ? p === 0
      : f.price === "under500" ? p > 0 && p < 500
      : f.price === "500to1000" ? p >= 500 && p <= 1000
      : p > 1000;
    if (!ok) return false;
  }

  if (f.day) {
    const diff = dayDiff(localDate(now, timeZone), localDate(plan.startsAt, timeZone));
    const ok =
      f.day === "today" ? diff === 0
      : f.day === "next3" ? diff >= 1 && diff <= 3
      : diff >= 0 && diff <= 7 && [0, 6].includes(localWeekday(plan.startsAt, timeZone));
    if (!ok) return false;
  }
  return true;
}

/** A plan is listed only while it is in the future and has a free spot. */
export function isListable(plan: PlanRecord, now: Date): boolean {
  return plan.startsAt > now && plan.taken < plan.capacity;
}

export function toCardDto(plan: PlanRecord): PlanCardDto {
  return {
    id: plan.id,
    source: plan.source,
    category: plan.category,
    hostType: plan.hostType,
    audience: plan.audience,
    title: plan.title,
    subtitle: plan.subtitle,
    startsAt: plan.startsAt.toISOString(),
    bookingOpensAt: plan.bookingOpensAt?.toISOString() ?? null,
    city: plan.city,
    area: plan.area,
    venueName: plan.venueName,
    location:
      plan.lat != null && plan.lng != null ? { lat: plan.lat, lng: plan.lng } : null,
    coverImageUrl: plan.coverImageUrl,
    price: plan.price,
    priceUnit: plan.priceUnit,
    paymentNote: plan.paymentNote,
    capacity: plan.capacity,
    taken: plan.taken,
    spotsLeft: Math.max(0, plan.capacity - plan.taken),
    minGuests: plan.minGuests,
    guestInitials: plan.guestInitials,
    community: plan.community,
    mode: plan.mode,
    hostName: plan.hostName,
    party: partyOptions(plan),
  };
}

/**
 * Mirrors the server-side booking rules (tableBookingRules, registerForMeetup)
 * so the app only offers choices the hold endpoint will accept.
 */
export function partyOptions(plan: PlanRecord): PartyOptionsDto {
  const left = Math.max(0, plan.capacity - plan.taken);
  const styleMax = plan.partyStyle === "open" ? MAX_PARTY_SEATS : plan.partyStyle === "couple" ? 2 : 1;
  const maxSeats = plan.partyStyle === "couple" && left < 2 ? 0 : Math.min(styleMax, left);
  return {
    style: plan.partyStyle,
    maxSeats,
    canLockPrivately: plan.privateLockable && plan.taken === 0 && plan.price > 0 && maxSeats >= 2,
    privateHoldFee: PRIVATE_HOLD_FEE_INR,
    groupOffers: plan.price > 0 ? [...GROUP_OFFERS] : [],
  };
}

const byStart = (a: PlanRecord, b: PlanRecord) =>
  a.startsAt.getTime() - b.startsAt.getTime();

export function buildExploreFeed(
  plans: PlanRecord[],
  filters: ExploreFilters,
  opts: { city: string; now?: Date; timeZone?: string },
): ExploreFeedDto {
  const now = opts.now ?? new Date();
  const tz = opts.timeZone ?? DEFAULT_TIME_ZONE;
  const sections: Record<PlanSection, PlanRecord[]> = {
    instant: [],
    open: [],
    comingSoon: [],
  };

  for (const plan of plans) {
    if (!isListable(plan, now)) continue;
    if (!matchesFilters(plan, filters, now, tz)) continue;
    sections[sectionOf(plan, now, tz)].push(plan);
  }

  // Coming soon is ordered by when booking opens; the rest by start time.
  sections.comingSoon.sort(
    (a, b) => (a.bookingOpensAt?.getTime() ?? 0) - (b.bookingOpensAt?.getTime() ?? 0),
  );
  sections.instant.sort(byStart);
  sections.open.sort(byStart);

  return {
    city: opts.city,
    generatedAt: now.toISOString(),
    instant: sections.instant.map(toCardDto),
    open: sections.open.map(toCardDto),
    comingSoon: sections.comingSoon.map(toCardDto),
  };
}
