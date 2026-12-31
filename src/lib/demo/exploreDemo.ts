import { membersGroupSlug } from "../hosting/hostPlan";
import { LAUNCH_CITY } from "../hyderabadAreas";
import {
  DietaryPreference,
  MenuPublishStatus,
  AuthProvider,
  BookingStatus,
  MeetupKind,
  MeetupRegistrationStatus,
  MeetupStatus,
  NytoTableType,
  PlanAudience,
  PlanHostType,
  PriceTier,
  TablePaymentType,
  TableStatus,
  VenueHostedBy,
  VerificationStatus,
  type PrismaClient,
} from "@prisma/client";

/**
 * Demo Explore content for previews: venues, clubs, plans and guests that
 * match the manager's reference design.
 *
 * - Runs only when DEMO_CONTENT=true (see index.ts).
 * - Idempotent: stable ids plus upserts, so it is safe to run on every boot.
 * - Evergreen: plan dates are recomputed from "now" on every run, so the
 *   feed never shows expired demo plans.
 * - Photos are bundled app assets (asset://explore/<key>.jpg).
 */

const TZ_OFFSET_MIN = 330; // Asia/Kolkata
const photo = (key: string) => `asset://explore/${key}.jpg`;

// ── Time helpers (IST) ──────────────────────────────────────────────────────

/** IST wall-clock time on today + [dayOffset], as a UTC Date. */
export function istAt(now: Date, dayOffset: number, hhmm: string): Date {
  const local = new Date(now.getTime() + TZ_OFFSET_MIN * 60_000);
  const [h, m] = hhmm.split(":").map(Number);
  const utc = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + dayOffset, h!, m!);
  return new Date(utc - TZ_OFFSET_MIN * 60_000);
}

/**
 * Today at [hhmm] if that is at least an hour away. Otherwise the next
 * half-hour that is at least 90 minutes away, so "Instant" plans always
 * have a future start.
 */
export function todayAt(now: Date, hhmm: string): Date {
  const target = istAt(now, 0, hhmm);
  if (target.getTime() - now.getTime() >= 60 * 60_000) return target;
  const half = 30 * 60_000;
  return new Date(Math.ceil((now.getTime() + 90 * 60_000) / half) * half);
}

/** Next occurrence of an IST weekday (0 = Sun), at least [minDays] ahead. */
export function nextWeekday(now: Date, weekday: number, hhmm: string, minDays = 1): Date {
  const localDow = new Date(now.getTime() + TZ_OFFSET_MIN * 60_000).getUTCDay();
  let offset = (weekday - localDow + 7) % 7;
  if (offset < minDays) offset += 7;
  return istAt(now, offset, hhmm);
}

const hours = (n: number) => n * 3_600_000;

// ── Catalogue ───────────────────────────────────────────────────────────────

const VENUES = [
  { id: "demo-v-olive", name: "Olive Courtyard", address: "Road No. 82, Jubilee Hills", area: "Jubilee Hills", lat: 17.4239, lng: 78.407, hostedBy: VenueHostedBy.NYTO, cover: "dining_supper" },
  { id: "demo-v-glasshouse", name: "The Glasshouse Kitchen", address: "Road No. 12, Banjara Hills", area: "Banjara Hills", lat: 17.4156, lng: 78.4347, hostedBy: VenueHostedBy.NYTO, cover: "dining_platter" },
  { id: "demo-v-skydeck", name: "SkyDeck Turf & Brew", address: "Financial District, Gachibowli", area: "Gachibowli", lat: 17.4401, lng: 78.3489, hostedBy: VenueHostedBy.PARTNER, cover: "sports_stadium" },
  { id: "demo-v-platinum", name: "Platinum Boutique Cinemas", address: "Road No. 36, Jubilee Hills", area: "Jubilee Hills", lat: 17.4305, lng: 78.4071, hostedBy: VenueHostedBy.PARTNER, cover: "movies_cinema" },
  { id: "demo-v-courtyard", name: "The Courtyard Screening Room", address: "Film Nagar Main Road", area: "Film Nagar", lat: 17.414, lng: 78.409, hostedBy: VenueHostedBy.PARTNER, cover: "movies_indie" },
  { id: "demo-v-meeple", name: "Meeple & Mug Board Game Café", address: "Botanical Garden Road, Kondapur", area: "Kondapur", lat: 17.4598, lng: 78.3637, hostedBy: VenueHostedBy.PARTNER, cover: "board_games" },
  { id: "demo-v-terrace", name: "Terrace 45 Lounge", address: "Road No. 45, Jubilee Hills", area: "Jubilee Hills", lat: 17.4318, lng: 78.3999, hostedBy: VenueHostedBy.PARTNER, cover: "music_live" },
  { id: "demo-v-grind", name: "The Daily Grind", address: "Ayyappa Society, Madhapur", area: "Madhapur", lat: 17.4486, lng: 78.3908, hostedBy: VenueHostedBy.PARTNER, cover: "work_cafe" },
  { id: "demo-v-smash", name: "Smash Court Arena", address: "Hitech City Main Road", area: "Hitech City", lat: 17.4474, lng: 78.3762, hostedBy: VenueHostedBy.PARTNER, cover: "sports_badminton" },
] as const;

/** Venue-page copy: what the place is, in one line each. */
const VENUE_PROFILE: Record<string, { cuisine: string; about: string }> = {
  "demo-v-olive": { cuisine: "Mediterranean · Courtyard dining", about: "A candlelit courtyard off Road 82, known for slow Mediterranean plates and long tables under the trees." },
  "demo-v-glasshouse": { cuisine: "Modern Indian · Wood-fired", about: "A glass-walled kitchen in Banjara Hills cooking seasonal Indian plates over open fire. Hosts NYTO’s women-led tables." },
  "demo-v-skydeck": { cuisine: "Rooftop turf · Craft brew", about: "Five-a-side turf on a Gachibowli rooftop, with a big screen and a brew bar for match nights." },
  "demo-v-platinum": { cuisine: "Boutique cinema", about: "A 40-seat recliner cinema in Jubilee Hills with a lounge for chai after the film." },
  "demo-v-courtyard": { cuisine: "Indie screening room", about: "Film Nagar’s small screening room for indie and world cinema, with a talk after every show." },
  "demo-v-meeple": { cuisine: "Board game café", about: "Over 300 games on the shelf and a Game Master who teaches any rule in five minutes." },
  "demo-v-terrace": { cuisine: "Rooftop lounge · Live music", about: "An open-air lounge on Road 45 with sunset acoustic sets and a vinyl corner." },
  "demo-v-grind": { cuisine: "Specialty coffee", about: "A Madhapur roastery café where founders meet over pour-overs before work." },
  "demo-v-smash": { cuisine: "Badminton courts", about: "Six wooden badminton courts off Hitech City Main Road, open from 6 AM." },
};

/** Menus served at the demo tables (one course per line). */
const MENUS = [
  {
    id: "demo-menu-olive", venueId: "demo-v-olive", name: "Chef’s courtyard tasting", dietaryType: DietaryPreference.NON_VEGETARIAN, costPerHead: 1199,
    description: "Mezze board — hummus, muhammara, warm pita\nGrilled chicken souvlaki or charred halloumi\nSaffron rice, roasted vegetables\nPistachio baklava with rose cream",
  },
  {
    id: "demo-menu-glasshouse", venueId: "demo-v-glasshouse", name: "Wood-fired seasonal menu", dietaryType: DietaryPreference.VEGETARIAN,
    costPerHead: 1099,
    description: "Smoked tomato rasam with millet crisps\nFire-roasted paneer tikka, mint chutney\nWood-fired vegetable biryani, burani raita\nJaggery phirni with toasted almonds",
  },
] as const;

const GROUPS = [
  { id: "demo-g-film", slug: "hyderabad-film-club", name: "Hyderabad Film Club", interests: ["movies"], description: "Curated indie screenings, director retrospectives and post-film Irani chai debates. Spoiler-free and warm to solo film lovers.", cover: "movies_indie", tagline: "Indie screenings and chai debates", update: "Wong Kar-wai week starts Friday. Seats open 48h before each screening.", verified: true },
  { id: "demo-g-skydeck", slug: "skydeck-sports-collective", name: "SkyDeck Sports Collective", interests: ["sports"], description: "4K rooftop screenings, reserved NYTO fan zones and match mixers with live half-time trivia.", cover: "sports_stadium", tagline: "Big matches, bigger crowds", update: "Fan zone for the derby is live. Bring your loudest jersey.", verified: true },
  { id: "demo-g-music", slug: "indie-music-collective", name: "Indie Music Collective", interests: ["music"], description: "Sunset acoustic sets, vinyl listening hours and people who trade favourite tracks.", cover: "music_live", tagline: "Sunset sets and vinyl hours", update: "Open-mic sign-ups for next month are now open in the club chat.", verified: true },
  { id: "demo-g-meeple", slug: "meeple-and-mug", name: "Meeple & Mug Game Nights", interests: ["games"], description: "Strategy mixers with a Game Master who teaches every rule in five minutes.", cover: "board_games", tagline: "Every rule taught in five minutes", update: "New: Wingspan and Cascadia added to the shelf.", verified: true },
  { id: "demo-g-founders", slug: "founders-hyderabad", name: "Founders Hyderabad", interests: ["work"], description: "Coffee walks and small-table conversations for people building things.", cover: "work_cafe", tagline: "Coffee walks for builders", update: "Demo night for side projects on the last Thursday.", verified: true },
  { id: "demo-g-members", slug: membersGroupSlug(LAUNCH_CITY), name: "NYTO Members", interests: [], description: "Plans hosted by verified NYTO members." },
] as const;

const GUESTS = ["Rohan", "Ananya", "Vikram", "Meera", "Aarav", "Priya", "Kabir", "Isha", "Arjun", "Diya", "Neel", "Sana"];

type TableSpec = {
  id: string; venueId: string; title: string; type: NytoTableType; startsAt: (now: Date) => Date;
  price: number; capacity: number; minGuests: number; guests: number; cover: string; photos: string[];
  vibe: string; inclusions: string[]; arrival: string; dress: string;
};

const TABLES: TableSpec[] = [
  {
    id: "demo-t-jubilee-supper", venueId: "demo-v-olive", title: "Jubilee Candlelit Supper Club", type: NytoTableType.COUPLES,
    startsAt: (n) => todayAt(n, "20:00"), price: 1199, capacity: 6, minGuests: 4, guests: 4,
    cover: "dining_supper", photos: ["dining_platter", "dining_cocktails"],
    vibe: "Three couples, one chef’s tasting table. Conversation for two, then six.",
    inclusions: ["3-course chef’s tasting menu", "Shared artisanal dessert platter", "Welcome botanical spritz"],
    arrival: "Arrive 15 minutes early and ask for the NYTO table.", dress: "Smart casual (no flip-flops or sportswear)",
  },
  {
    id: "demo-t-women-long-table", venueId: "demo-v-glasshouse", title: "Saturday Women-Led Long Table", type: NytoTableType.WOMEN_LED,
    startsAt: (n) => nextWeekday(n, 6, "19:30"), price: 1099, capacity: 6, minGuests: 4, guests: 2,
    cover: "dining_platter", photos: ["dining_supper", "dining_cocktails"],
    vibe: "Warm, effortless conversation over wood-fired plates — a room that starts with her.",
    inclusions: ["3-course dinner, all-inclusive", "Welcome signature mocktail", "No bill-splitting awkwardness"],
    arrival: "Arrive 15 minutes early — hosted by a verified NYTO lead.", dress: "Elevated evening casual",
  },
];

type MeetupSpec = {
  id: string; groupId: string; venueId: string; title: string; subtitle: string; category: string;
  hostType: PlanHostType; audience: PlanAudience; startsAt: (now: Date) => Date; opensBefore?: number;
  price: number; capacity: number; minGuests: number; guests: number; paymentNote: string;
  cover: string; photos: string[]; inclusions: string[]; arrival: string; dress: string;
};

const MEETUPS: MeetupSpec[] = [
  {
    id: "demo-m-indie-cinema", groupId: "demo-g-members", venueId: "demo-v-platinum", title: "Indie Cinema & Espresso",
    subtitle: "Don’t want to go solo? Match first, then book seats next to each other in chat.", category: "movies",
    hostType: PlanHostType.MEMBER, audience: PlanAudience.SOLO, startsAt: (n) => todayAt(n, "21:30"),
    price: 0, capacity: 4, minGuests: 2, guests: 2, paymentNote: "Split tickets in chat",
    cover: "movies_cinema", photos: ["movies_indie"],
    inclusions: ["No ticket risk until you’re matched", "Pick seats together in chat", "Optional 20-minute coffee walk after"],
    arrival: "Meet at the theatre espresso bar 15 minutes early.", dress: "Cosy cinema casual",
  },
  {
    id: "demo-m-arsenal-watch", groupId: "demo-g-skydeck", venueId: "demo-v-skydeck", title: "Premier League Watch Party: Arsenal vs Chelsea",
    subtitle: "Reserved front-screen sofa zone for football fans, with half-time trivia.", category: "sports",
    hostType: PlanHostType.VENUE, audience: PlanAudience.OPEN, startsAt: (n) => todayAt(n, "20:30"),
    price: 350, capacity: 8, minGuests: 4, guests: 5, paymentNote: "Cover + 1 drink",
    cover: "sports_stadium", photos: ["dining_platter"],
    inclusions: ["Reserved front-screen lounge seating", "1 craft pint or zero-proof cooler", "Half-time score prediction prize"],
    arrival: "Arrive 15 minutes before kick-off.", dress: "Club jerseys encouraged · Casual",
  },
  {
    id: "demo-m-film-club", groupId: "demo-g-film", venueId: "demo-v-courtyard", title: "Sunday Classic Film Club & Chai Roundtable",
    subtitle: "Private 4K screening room, followed by an hour of lively cinema debate and chai.", category: "movies",
    hostType: PlanHostType.COMMUNITY, audience: PlanAudience.OPEN, startsAt: (n) => nextWeekday(n, 0, "16:00"),
    price: 300, capacity: 24, minGuests: 10, guests: 12, paymentNote: "All-inclusive",
    cover: "movies_indie", photos: ["movies_cinema", "dining_cocktails"],
    inclusions: ["Private screening-room recliner", "Artisanal chai & baked snacks", "Hosted post-film roundtable"],
    arrival: "Doors open 3:45 PM · Screening starts sharp at 4:00 PM.", dress: "Smart casual",
  },
  {
    id: "demo-m-catan", groupId: "demo-g-meeple", venueId: "demo-v-meeple", title: "Catan & Codenames Strategy Mixer",
    subtitle: "A Game Master teaches the rules in five minutes — zero awkward small talk.", category: "games",
    hostType: PlanHostType.VENUE, audience: PlanAudience.SOLO, startsAt: (n) => istAt(n, 1, "19:30"),
    price: 399, capacity: 6, minGuests: 4, guests: 4, paymentNote: "Cover + café tab",
    cover: "board_games", photos: ["work_cafe"],
    inclusions: ["3-hour game library pass + Game Master", "1 specialty cold brew or hot chocolate", "Order snacks individually at the table"],
    arrival: "Arrive by 7:20 PM so everyone starts round one together.", dress: "Casual",
  },
  {
    id: "demo-m-rooftop-vinyl", groupId: "demo-g-music", venueId: "demo-v-terrace", title: "Rooftop Acoustic & Vinyl Listening Session",
    subtitle: "Sunset acoustic sets, craft mocktails, and music lovers trading favourite tracks.", category: "music",
    hostType: PlanHostType.COMMUNITY, audience: PlanAudience.OPEN, startsAt: (n) => nextWeekday(n, 6, "18:30"),
    price: 599, capacity: 16, minGuests: 8, guests: 9, paymentNote: "All-inclusive",
    cover: "music_live", photos: ["dining_cocktails"],
    inclusions: ["Rooftop entry & reserved lounge cluster", "2 handcrafted drinks + tapas", "Open vinyl request hour"],
    arrival: "Arrive by 6:15 PM for sunset welcome drinks.", dress: "Smart casual / indie chic",
  },
  // Coming soon: booking opens later.
  {
    id: "demo-m-founder-walk", groupId: "demo-g-founders", venueId: "demo-v-grind", title: "Founder Coffee Walk",
    subtitle: "A slow loop through Madhapur with six people building things, ending over pour-overs.", category: "work",
    hostType: PlanHostType.COMMUNITY, audience: PlanAudience.OPEN, startsAt: (n) => nextWeekday(n, 1, "08:00", 3), opensBefore: 48,
    price: 249, capacity: 8, minGuests: 4, guests: 0, paymentNote: "Coffee included",
    cover: "work_cafe", photos: [], inclusions: ["Guided 3 km walk", "Pour-over coffee"], arrival: "Meet at the café entrance.", dress: "Comfortable shoes",
  },
  {
    id: "demo-m-badminton", groupId: "demo-g-skydeck", venueId: "demo-v-smash", title: "Badminton Doubles",
    subtitle: "Rotating doubles for intermediate players. Rackets available.", category: "sports",
    hostType: PlanHostType.VENUE, audience: PlanAudience.OPEN, startsAt: (n) => nextWeekday(n, 3, "19:00", 4), opensBefore: 48,
    price: 299, capacity: 8, minGuests: 4, guests: 0, paymentNote: "Court + shuttles",
    cover: "sports_badminton", photos: [], inclusions: ["90 minutes of court time", "Feather shuttles"], arrival: "Arrive 10 minutes early to warm up.", dress: "Non-marking shoes",
  },
  {
    id: "demo-m-imax", groupId: "demo-g-film", venueId: "demo-v-platinum", title: "IMAX Sci-Fi Re-release",
    subtitle: "A big-screen sci-fi re-release with a small group, then chai and a long chat about it.", category: "movies",
    hostType: PlanHostType.COMMUNITY, audience: PlanAudience.OPEN, startsAt: (n) => nextWeekday(n, 6, "21:00", 7), opensBefore: 96,
    price: 450, capacity: 12, minGuests: 6, guests: 0, paymentNote: "Ticket included",
    cover: "movies_cinema", photos: [], inclusions: ["Premium IMAX seat", "Chai after the film"], arrival: "Collect tickets from the host at 8:40 PM.", dress: "Casual",
  },
];

// ── Runner ──────────────────────────────────────────────────────────────────

export async function refreshExploreDemo(prisma: PrismaClient, now = new Date()): Promise<void> {
  const city = "Hyderabad";

  for (const v of VENUES) {
    const data = {
      name: v.name, address: v.address, city, area: v.area, lat: v.lat, lng: v.lng,
      hostedBy: v.hostedBy, isActive: true, coverImageUrl: photo(v.cover),
      cuisine: VENUE_PROFILE[v.id]?.cuisine ?? null, about: VENUE_PROFILE[v.id]?.about ?? null,
    };
    await prisma.venue.upsert({ where: { id: v.id }, create: { id: v.id, ...data }, update: data });
  }

  for (const m of MENUS) {
    const data = {
      venueId: m.venueId, name: m.name, description: m.description, dietaryType: m.dietaryType,
      costPerHead: m.costPerHead, publishStatus: MenuPublishStatus.PUBLISHED,
    };
    await prisma.venueMenu.upsert({ where: { id: m.id }, create: { id: m.id, ...data }, update: data });
  }

  // Clubs are keyed by slug: reuse an existing club with the same slug.
  const groupIds = new Map<string, string>();
  // The members group used to be seeded as "nyto-members"; move it to the
  // slug hosting uses, so member plans and demo plans share one group.
  const legacy = await prisma.meetupGroup.findUnique({ where: { slug: "nyto-members" }, select: { id: true } });
  if (legacy) {
    const slug = membersGroupSlug(LAUNCH_CITY);
    await prisma.meetupGroup.deleteMany({ where: { slug, meetups: { none: {} } } });
    await prisma.meetupGroup.update({ where: { id: legacy.id }, data: { slug } });
  }

  for (const g of GROUPS) {
    const club = "cover" in g ? g : null;
    const data = {
      name: g.name,
      description: g.description,
      interests: [...g.interests],
      city,
      isActive: true,
      coverImageUrl: club ? photo(club.cover) : null,
      tagline: club?.tagline ?? null,
      verified: club?.verified ?? false,
      latestUpdate: club?.update ?? null,
      latestUpdateAt: club ? new Date(now.getTime() - 2 * 86_400_000) : null,
    };
    const row = await prisma.meetupGroup.upsert({
      where: { slug: g.slug },
      create: { id: g.id, slug: g.slug, ...data },
      update: data,
      select: { id: true },
    });
    groupIds.set(g.id, row.id);
  }

  const guestIds = await upsertGuests(prisma);

  for (const t of TABLES) {
    const startsAt = t.startsAt(now);
    const data = {
      venueId: t.venueId, title: t.title, tableType: t.type, startsAt,
      bookingOpensAt: new Date(now.getTime() - hours(24)),
      priceTier: PriceTier.EVENING, seatPrice: t.price, capacity: t.capacity, minGuests: t.minGuests,
      paymentType: TablePaymentType.ALL_INCLUSIVE, status: TableStatus.OPEN,
      vibeCopy: t.vibe, inclusions: t.inclusions, arrivalNote: t.arrival, dressCode: t.dress,
      menuId: MENUS.find((m) => m.venueId === t.venueId)?.id ?? null,
      coverImageUrl: photo(t.cover), photoUrls: t.photos.map(photo), icebreakers: [],
    };
    await prisma.supperTable.upsert({ where: { id: t.id }, create: { id: t.id, ...data }, update: data });
    for (let i = 0; i < t.guests; i++) {
      const id = `${t.id}-bk-${i}`;
      await prisma.booking.upsert({
        where: { id },
        create: { id, tableId: t.id, userId: guestIds[i % guestIds.length]!, status: BookingStatus.CONFIRMED, seatsBooked: 1, amountPaid: t.price, paidAt: now },
        update: {},
      });
    }
  }

  for (const m of MEETUPS) {
    const startsAt = m.startsAt(now);
    const data = {
      groupId: groupIds.get(m.groupId)!, venueId: m.venueId, kind: m.price > 0 ? MeetupKind.PAID : MeetupKind.FREE,
      status: MeetupStatus.PUBLISHED, title: m.title, subtitle: m.subtitle, description: m.subtitle,
      category: m.category, hostType: m.hostType, audience: m.audience, startsAt,
      endsAt: new Date(startsAt.getTime() + hours(3)),
      bookingOpensAt: m.opensBefore ? new Date(startsAt.getTime() - hours(m.opensBefore)) : null,
      capacity: m.capacity, minGuests: m.minGuests, ticketAmount: m.price, paymentNote: m.paymentNote,
      publicLocation: VENUES.find((v) => v.id === m.venueId)!.area,
      coverImageUrl: photo(m.cover), photoUrls: m.photos.map(photo), inclusions: m.inclusions,
      arrivalNote: m.arrival, dressCode: m.dress,
    };
    await prisma.meetup.upsert({ where: { id: m.id }, create: { id: m.id, ...data }, update: data });
    for (let i = 0; i < m.guests; i++) {
      const userId = guestIds[i % guestIds.length]!;
      await prisma.meetupRegistration.upsert({
        where: { meetupId_userId: { meetupId: m.id, userId } },
        create: { meetupId: m.id, userId, status: MeetupRegistrationStatus.CONFIRMED, seats: 1, amountPaid: m.price, paidAt: now },
        update: {},
      });
    }
  }
}

async function upsertGuests(prisma: PrismaClient): Promise<string[]> {
  const ids: string[] = [];
  for (const [i, name] of GUESTS.entries()) {
    const id = `demo-guest-${String(i + 1).padStart(2, "0")}`;
    const data = {
      firstName: name, fullName: name, authProvider: AuthProvider.EMAIL,
      email: `${id}@demo.nyto.invalid`, verificationStatus: VerificationStatus.APPROVED, isAgeVerified: true,
    };
    await prisma.user.upsert({ where: { id }, create: { id, ...data }, update: {} });
    ids.push(id);
  }
  return ids;
}
