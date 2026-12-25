import type {
  ExploreFeedDto,
  ExploreFilters,
  PartyOptionsDto,
  PlanCardDto,
  PlanCategory,
  PlanRecord,
  PlanSection,
} from "./types";
import { GROUP_OFFERS, MAX_PARTY_SEATS, PRIVATE_HOLD_FEE_INR } from "../pricing";
import type { FreeTime } from "../profileIntents";

/**
 * Pure Explore feed logic: sectioning, filtering and ordering.
 * No I/O, so all of it is unit-tested in feed.test.ts.
 */

const DEFAULT_TIME_ZONE = "Asia/Kolkata";

/** Words a guest might search for that name a category rather than a plan. */
const CATEGORY_WORDS: Readonly<Record<PlanCategory, string>> = {
  dining: "dining dinner supper lunch brunch food table",
  sports: "sports game match play fitness outdoors",
  movies: "movies movie cinema film screening show",
  art: "art arts painting pottery workshop gallery sketching craft",
  games: "games board games gaming quiz",
  music: "music live gig concert",
  work: "work networking founders builders talk",
};

/** Lower-cased, accent-free text, so "Café" matches "cafe". */
function fold(text: string): string {
  return text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** Search words in [q]: at most 8, each 2+ characters, so stray letters don't narrow results. */
export function searchTerms(q: string | undefined): string[] {
  if (!q) return [];
  return [...new Set(fold(q).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2))].slice(0, 8);
}

/** Every search word appears somewhere in the plan's public details. */
export function matchesSearch(plan: PlanRecord, terms: readonly string[]): boolean {
  if (terms.length === 0) return true;
  const haystack = fold(
    [
      plan.title,
      plan.subtitle,
      plan.venueName,
      plan.area,
      plan.community?.name,
      plan.hostName,
      CATEGORY_WORDS[plan.category],
    ]
      .filter(Boolean)
      .join(" "),
  );
  return terms.every((t) => haystack.includes(t));
}

/** True when any filter or search is in force: the guest is looking for something specific. */
export function isNarrowed(f: ExploreFilters): boolean {
  return Boolean(f.category || f.area || f.day || f.price || f.audience || f.hostType || searchTerms(f.q).length);
}

/** Calendar date (YYYY-MM-DD) of [d] in [timeZone]. */
export function localDate(d: Date, timeZone = DEFAULT_TIME_ZONE): string {
  return d.toLocaleDateString("en-CA", { timeZone });
}

function localHour(d: Date, timeZone: string): number {
  return Number(d.toLocaleTimeString("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone }).slice(0, 2));
}

/**
 * Whether a plan starting at [start] falls in one of the member's usual free
 * times (local clock): mornings before noon, afternoons 12–5, evenings from
 * 5, weekends Sat/Sun. Same rule as the app's FreeTime.fits.
 */
export function fitsFreeTimes(start: Date, times: readonly FreeTime[], timeZone = DEFAULT_TIME_ZONE): boolean {
  const hour = localHour(start, timeZone);
  const weekday = localWeekday(start, timeZone);
  return times.some((t) => {
    switch (t) {
      case "morning":
        return hour < 12;
      case "afternoon":
        return hour >= 12 && hour < 17;
      case "evening":
        return hour >= 17;
      case "weekend":
        return weekday === 0 || weekday === 6;
    }
  });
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
  if (!matchesSearch(plan, searchTerms(f.q))) return false;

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
    venue: plan.venue,
    dietary: plan.dietary,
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

/**
 * Flags the viewer's own plans in a built feed. Only meetups have member
 * hosts; ids are matched within that source so a table can never collide.
 */
export function markHostedByViewer(feed: ExploreFeedDto, hostedMeetupIds: ReadonlySet<string>): ExploreFeedDto {
  if (hostedMeetupIds.size === 0) return feed;
  const mark = (cards: PlanCardDto[]) =>
    cards.map((c) => (c.source === "meetup" && hostedMeetupIds.has(c.id) ? { ...c, hostedByMe: true } : c));
  const one = (c: PlanCardDto | null) => (c ? mark([c])[0]! : null);
  return {
    ...feed,
    instant: mark(feed.instant),
    open: mark(feed.open),
    comingSoon: mark(feed.comingSoon),
    // Recommendations are for discovering others' plans, never your own.
    featured: (() => { const c = one(feed.featured); return c?.hostedByMe ? null : c; })(),
    forYou: mark(feed.forYou).filter((c) => !c.hostedByMe),
  };
}

export function buildExploreFeed(
  plans: PlanRecord[],
  filters: ExploreFilters,
  opts: {
    city: string;
    now?: Date;
    timeZone?: string;
    /** Categories the viewer's interests point to, strongest first (see interests.ts). */
    interests?: readonly PlanCategory[];
    /** When the viewer is usually free; plans at those times lead For you. */
    freeTimes?: readonly FreeTime[];
  },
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

  // The curated extras only help while browsing; once someone filters or
  // searches, they get exactly what they asked for.
  const browsing = !isNarrowed(filters);
  const featured = browsing ? pickFeatured([...sections.instant, ...sections.open], now) : null;
  const without = (list: PlanRecord[]) => (featured ? list.filter((p) => p !== featured) : list);
  const forYou = browsing ? pickForYou([...sections.instant, ...sections.open], opts.interests ?? [], featured, opts.freeTimes ?? [], tz) : [];

  return {
    city: opts.city,
    generatedAt: now.toISOString(),
    instant: without(sections.instant).map(toCardDto),
    open: without(sections.open).map(toCardDto),
    comingSoon: sections.comingSoon.map(toCardDto),
    featured: featured ? toCardDto(featured) : null,
    forYou: forYou.map(toCardDto),
  };
}

/** Most plans "For Your Vibe" lists. */
export const FOR_YOU_LIMIT = 6;

/**
 * The plan worth spotlighting: hosted by NYTO, a club or a venue (not a
 * member's one-off), with a photo, at least one spot left, and the most
 * momentum: fuller plans and sooner ones score higher. Null when nothing
 * qualifies, so the app simply shows no spotlight.
 */
export function pickFeatured(bookable: readonly PlanRecord[], now: Date): PlanRecord | null {
  let best: PlanRecord | null = null;
  let bestScore = -Infinity;
  for (const p of bookable) {
    if (p.hostType === "MEMBER" || !p.coverImageUrl || p.taken >= p.capacity) continue;
    const fill = p.capacity > 0 ? p.taken / p.capacity : 0;
    const daysAway = Math.max(0, (p.startsAt.getTime() - now.getTime()) / 86_400_000);
    const original = p.hostType === "NYTO_ORIGINAL" ? 0.15 : 0;
    const score = fill + original - Math.min(daysAway, 14) * 0.03;
    if (score > bestScore || (score === bestScore && best && p.startsAt < best.startsAt)) {
      best = p;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Plans in the viewer's strongest interest categories first, each category
 * in start order, capped at FOR_YOU_LIMIT. Plans at the member's usual free
 * times come first. Empty for someone with no matching interests: the app
 * then hides the row.
 */
export function pickForYou(
  bookable: readonly PlanRecord[],
  interests: readonly PlanCategory[],
  exclude: PlanRecord | null,
  freeTimes: readonly FreeTime[] = [],
  timeZone = DEFAULT_TIME_ZONE,
): PlanRecord[] {
  if (interests.length === 0) return [];
  const rank = new Map(interests.map((c, i) => [c, i] as const));
  const free = (p: PlanRecord) => (freeTimes.length === 0 || fitsFreeTimes(p.startsAt, freeTimes, timeZone) ? 0 : 1);
  return bookable
    .filter((p) => p !== exclude && rank.has(p.category))
    .sort((a, b) => free(a) - free(b) || rank.get(a.category)! - rank.get(b.category)! || byStart(a, b))
    .slice(0, FOR_YOU_LIMIT);
}
