import {
  DietaryPreference,
  MeetupStatus,
  NytoTableType,
  PlanAudience,
  PlanHostType,
  PlanMode,
  TablePaymentType,
  VenueHostedBy,
  type Prisma,
} from "@prisma/client";
import { seatsHoldingCapacity } from "../bookingSeats";
import { seatsHoldingMeetup } from "../meetupLifecycle";
import { prisma } from "../prisma";
import { OPEN_FOR_SEATS } from "../tableInventoryStatus";
import { PLAN_CATEGORIES, type PartyStyle, type PlanCategory, type PlanRecord } from "./types";

/**
 * Loads SupperTables and Meetups and normalises both into [PlanRecord].
 * The query and mapping code lives here; the feed rules live in feed.ts.
 */

/** How far ahead Explore looks. */
const HORIZON_DAYS = 21;
const MAX_INITIALS = 3;

const tableInclude = {
  venue: true,
  menu: { select: { name: true, description: true, dietaryType: true, costPerHead: true } },
  bookings: {
    select: {
      status: true,
      seatsBooked: true,
      lockedSeats: true,
      createdAt: true,
      user: { select: { firstName: true } },
    },
  },
} satisfies Prisma.SupperTableInclude;

const meetupInclude = {
  venue: true,
  group: { select: { id: true, name: true } },
  host: { select: { firstName: true } },
  registrations: {
    select: {
      status: true,
      seats: true,
      user: { select: { firstName: true } },
    },
  },
} satisfies Prisma.MeetupInclude;

type TableRow = Prisma.SupperTableGetPayload<{ include: typeof tableInclude }>;
type MeetupRow = Prisma.MeetupGetPayload<{ include: typeof meetupInclude }>;

const TABLE_TITLES: Record<NytoTableType, string> = {
  WEEKLY: "Weekly NYTO Table",
  WOMEN_LED: "Women-Led Long Table",
  COUPLES: "Couples Supper Table",
  SINGLES: "Singles Supper Table",
};

const TABLE_AUDIENCE: Record<NytoTableType, PlanAudience> = {
  WEEKLY: PlanAudience.OPEN,
  WOMEN_LED: PlanAudience.WOMEN_LED,
  COUPLES: PlanAudience.COUPLES,
  SINGLES: PlanAudience.SOLO,
};

function initials(names: (string | null | undefined)[]): string[] {
  return names
    .map((n) => n?.trim().charAt(0).toUpperCase())
    .filter((c): c is string => Boolean(c))
    .slice(0, MAX_INITIALS);
}

/** Hosts that have a public club page (linked from the card badge). */
const HOSTS_WITH_PAGE = new Set<PlanHostType>([PlanHostType.COMMUNITY, PlanHostType.VENUE]);

const CONFIRMED = new Set(["CONFIRMED", "ATTENDED"]);

function matchCategory(raw: string | null | undefined): PlanCategory | null {
  const s = (raw ?? "").toLowerCase();
  if (!s) return null;
  const direct = PLAN_CATEGORIES.find((c) => c === s);
  if (direct) return direct;
  if (/sport|fitness|\brun(s|ning)?\b|\bmatch|turf|padel|badminton|cricket|football|\bwalks?\b|hike|hiking|trek|cycl|yoga|outdoor/.test(s)) return "sports";
  if (/movie|\bfilms?\b|cinema|screening/.test(s)) return "movies";
  if (/\barts?\b|paint|potter|gallery|sketch|craft|calligraph/.test(s)) return "art";
  if (/\bgames?\b|board ?game|trivia|quiz/.test(s)) return "games";
  if (/music|\bgigs?\b|vinyl|\blive\b|jam|karaoke/.test(s)) return "music";
  if (/\bwork|tech\b|founder|startup|cowork/.test(s)) return "work";
  if (/dine|dining|dinner|supper|brunch|lunch|food|cafe|coffee|chai/.test(s)) return "dining";
  return null;
}

/**
 * Meetup categories are free text ("City", "Food walk"…). Read the category
 * first, then the title as a hint, and only then fall back to dining.
 */
export function categoryFrom(raw: string | null | undefined, title?: string | null): PlanCategory {
  return matchCategory(raw) ?? matchCategory(title) ?? "dining";
}

export function tableToPlan(t: TableRow, now = new Date()): PlanRecord {
  return {
    id: t.id,
    source: "table",
    category: "dining",
    hostType:
      t.venue.hostedBy === VenueHostedBy.NYTO ? PlanHostType.NYTO_ORIGINAL : PlanHostType.VENUE,
    audience: TABLE_AUDIENCE[t.tableType],
    title: t.title ?? t.venue.name,
    subtitle: t.vibeCopy ?? TABLE_TITLES[t.tableType],
    startsAt: t.startsAt,
    bookingOpensAt: t.bookingOpensAt,
    city: t.venue.city,
    area: t.venue.area,
    venueName: t.venue.name,
    lat: t.venue.lat,
    lng: t.venue.lng,
    coverImageUrl: t.coverImageUrl ?? t.venue.coverImageUrl,
    price: t.seatPrice,
    priceUnit: "seat",
    paymentNote: t.paymentType === TablePaymentType.ALL_INCLUSIVE ? "All-inclusive" : "Pay your own bill",
    capacity: t.capacity,
    taken: seatsHoldingCapacity(t.bookings, now),
    minGuests: t.minGuests,
    guestInitials: initials(t.bookings.filter((b) => CONFIRMED.has(b.status)).map((b) => b.user.firstName)),
    community: null,
    mode: PlanMode.SEATS,
    hostName: null,
    partyStyle: TABLE_PARTY_STYLE[t.tableType],
    privateLockable: t.tableType === NytoTableType.WEEKLY || t.tableType === NytoTableType.WOMEN_LED,
    venue: { id: t.venue.id, name: t.venue.name, area: t.venue.area },
    dietary: t.dietary ?? t.menu?.dietaryType ?? null,
  };
}

/** Mirrors assertBookingAllowed: who can book each table type, and how. */
const TABLE_PARTY_STYLE: Record<NytoTableType, PartyStyle> = {
  WEEKLY: "open",
  WOMEN_LED: "open",
  COUPLES: "couple",
  SINGLES: "solo",
};

export function meetupToPlan(m: MeetupRow): PlanRecord {
  return {
    id: m.id,
    source: "meetup",
    category: categoryFrom(m.category, m.title),
    hostType: m.hostType,
    audience: m.audience,
    title: m.title,
    subtitle: m.subtitle ?? m.description,
    startsAt: m.startsAt,
    bookingOpensAt: m.bookingOpensAt,
    city: m.venue?.city ?? "Hyderabad",
    area: m.venue?.area ?? m.area,
    venueName: m.venue?.name ?? m.publicLocation,
    lat: m.venue?.lat ?? null,
    lng: m.venue?.lng ?? null,
    coverImageUrl: m.coverImageUrl ?? m.venue?.coverImageUrl ?? null,
    price: m.ticketAmount,
    priceUnit: m.capacity > 12 ? "pass" : "seat",
    paymentNote: m.paymentNote,
    capacity: m.capacity,
    taken: seatsHoldingMeetup(m.registrations),
    minGuests: m.minGuests,
    guestInitials: initials(m.registrations.filter((r) => CONFIRMED.has(r.status)).map((r) => r.user.firstName)),
    community: HOSTS_WITH_PAGE.has(m.hostType) ? { id: m.group.id, name: m.group.name } : null,
    mode: m.mode,
    hostName: m.hostType === PlanHostType.MEMBER ? (m.host?.firstName ?? null) : null,
    partyStyle: "open",
    privateLockable: false,
    venue: m.venue ? { id: m.venue.id, name: m.venue.name, area: m.venue.area } : null,
    dietary: m.dietary,
  };
}

export async function loadExplorePlans(city: string, now = new Date()): Promise<PlanRecord[]> {
  const horizon = new Date(now.getTime() + HORIZON_DAYS * 86_400_000);
  const window = { gt: now, lt: horizon };
  const [tables, meetups] = await Promise.all([
    prisma.supperTable.findMany({
      where: { status: { in: OPEN_FOR_SEATS }, startsAt: window, venue: { city, isActive: true } },
      include: tableInclude,
    }),
    prisma.meetup.findMany({
      where: {
        status: MeetupStatus.PUBLISHED,
        startsAt: window,
        OR: [{ venue: { city } }, { venueId: null, group: { city } }],
      },
      include: meetupInclude,
    }),
  ]);
  return [...tables.map((t) => tableToPlan(t, now)), ...meetups.map(meetupToPlan)];
}

/** Everything the detail screen needs beyond the card. */
export interface PlanDetailExtras {
  description: string | null;
  photoUrls: string[];
  arrivalNote: string | null;
  dressCode: string | null;
  inclusions: string[];
  address: string | null;
  menu: PlanMenu | null;
}

/** What is served, for the plan page. */
export interface PlanMenu {
  name: string | null;
  courses: string[];
  costPerHead: number | null;
}

/** Splits a menu description into courses: one per non-empty line. */
export function menuCourses(description: string | null | undefined): string[] {
  return (description ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

export async function loadPlanDetail(
  source: "table" | "meetup",
  id: string,
  now = new Date(),
): Promise<{ plan: PlanRecord; extras: PlanDetailExtras } | null> {
  if (source === "table") {
    const t = await prisma.supperTable.findUnique({ where: { id }, include: tableInclude });
    if (!t) return null;
    return {
      plan: tableToPlan(t, now),
      extras: {
        description: t.vibeCopy,
        photoUrls: dedupe([t.coverImageUrl, ...t.photoUrls, t.venue.coverImageUrl, ...t.venue.photoUrls]),
        arrivalNote: t.arrivalNote,
        dressCode: t.dressCode,
        inclusions: t.inclusions,
        address: t.venue.address,
        menu: t.menu
          ? { name: t.menu.name, courses: menuCourses(t.menu.description), costPerHead: t.menu.costPerHead }
          : null,
      },
    };
  }
  const m = await prisma.meetup.findUnique({ where: { id }, include: meetupInclude });
  if (!m || m.status !== MeetupStatus.PUBLISHED) return null;
  return {
    plan: meetupToPlan(m),
    extras: {
      description: m.description,
      photoUrls: dedupe([m.coverImageUrl, ...m.photoUrls, m.venue?.coverImageUrl, ...(m.venue?.photoUrls ?? [])]),
      arrivalNote: m.arrivalNote,
      dressCode: m.dressCode,
      inclusions: m.inclusions,
      // Exact location stays private until booking; show the public one.
      address: m.publicLocation,
      menu: m.menuCourses.length ? { name: null, courses: m.menuCourses, costPerHead: null } : null,
    },
  };
}

function dedupe(urls: (string | null | undefined)[]): string[] {
  return [...new Set(urls.filter((u): u is string => Boolean(u)))];
}

/** Public venue page: who they are, what they serve, and what they host next. */
export interface VenuePage {
  id: string;
  name: string;
  area: string | null;
  city: string;
  address: string;
  location: { lat: number; lng: number } | null;
  about: string | null;
  cuisine: string | null;
  coverImageUrl: string | null;
  photoUrls: string[];
  /** NYTO curates it, or the venue runs its own plans. */
  hostedBy: VenueHostedBy;
  menus: { id: string; name: string; dietary: DietaryPreference; courses: string[]; costPerHead: number }[];
  upcoming: PlanRecord[];
  /** Plans already held here: social proof on the page. */
  pastCount: number;
}

export async function loadVenuePage(id: string, now = new Date()): Promise<VenuePage | null> {
  const venue = await prisma.venue.findFirst({ where: { id, isActive: true } });
  if (!venue) return null;
  const horizon = new Date(now.getTime() + HORIZON_DAYS * 86_400_000);
  const window = { gt: now, lt: horizon };
  const [tables, meetups, menus, pastTables, pastMeetups] = await Promise.all([
    prisma.supperTable.findMany({ where: { venueId: id, status: { in: OPEN_FOR_SEATS }, startsAt: window }, include: tableInclude }),
    prisma.meetup.findMany({ where: { venueId: id, status: MeetupStatus.PUBLISHED, startsAt: window }, include: meetupInclude }),
    // Published menus, plus any menu an upcoming table already serves.
    prisma.venueMenu.findMany({
      where: {
        venueId: id,
        OR: [{ publishStatus: "PUBLISHED" }, { tables: { some: { startsAt: window, status: { in: OPEN_FOR_SEATS } } } }],
      },
      orderBy: { costPerHead: "asc" },
      take: 6,
    }),
    prisma.supperTable.count({ where: { venueId: id, startsAt: { lte: now }, status: { not: "CANCELLED" } } }),
    prisma.meetup.count({ where: { venueId: id, startsAt: { lte: now }, status: { in: [MeetupStatus.PUBLISHED, MeetupStatus.COMPLETED] } } }),
  ]);
  const upcoming = [...tables.map((t) => tableToPlan(t, now)), ...meetups.map(meetupToPlan)].sort(
    (a, b) => a.startsAt.getTime() - b.startsAt.getTime(),
  );
  return {
    id: venue.id,
    name: venue.name,
    area: venue.area,
    city: venue.city,
    address: venue.address,
    location: venue.lat != null && venue.lng != null ? { lat: venue.lat, lng: venue.lng } : null,
    about: venue.about,
    cuisine: venue.cuisine,
    coverImageUrl: venue.coverImageUrl,
    photoUrls: dedupe([venue.coverImageUrl, ...venue.photoUrls]),
    hostedBy: venue.hostedBy,
    menus: menus.map((m) => ({
      id: m.id,
      name: m.name,
      dietary: m.dietaryType,
      courses: menuCourses(m.description),
      costPerHead: m.costPerHead,
    })),
    upcoming,
    pastCount: pastTables + pastMeetups,
  };
}

/** A venue in the Clubs & venues directory. */
export interface VenueSummary {
  id: string;
  name: string;
  area: string | null;
  cuisine: string | null;
  coverImageUrl: string | null;
  upcoming: number;
}

/** Active venues in a city, busiest first (most upcoming plans), then by name. */
export async function listVenues(city: string, now = new Date()): Promise<VenueSummary[]> {
  const horizon = new Date(now.getTime() + HORIZON_DAYS * 86_400_000);
  const window = { gt: now, lt: horizon };
  const venues = await prisma.venue.findMany({
    where: { isActive: true, city: { equals: city, mode: "insensitive" } },
    select: {
      id: true,
      name: true,
      area: true,
      cuisine: true,
      coverImageUrl: true,
      _count: {
        select: {
          tables: { where: { startsAt: window, status: { in: OPEN_FOR_SEATS } } },
          meetups: { where: { startsAt: window, status: MeetupStatus.PUBLISHED } },
        },
      },
    },
    take: 100,
  });
  return venues
    .map((v) => ({
      id: v.id,
      name: v.name,
      area: v.area,
      cuisine: v.cuisine,
      coverImageUrl: v.coverImageUrl,
      upcoming: v._count.tables + v._count.meetups,
    }))
    .sort((a, b) => b.upcoming - a.upcoming || a.name.localeCompare(b.name));
}
