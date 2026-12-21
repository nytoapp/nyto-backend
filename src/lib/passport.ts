import { BookingStatus, MeetupRegistrationStatus } from "@prisma/client";
import { prisma } from "./prisma";

/**
 * The member's "plan passport": one stamp per plan they actually showed up
 * for, where those plans took them, and how many people they met there.
 *
 * Privacy: the people met are a count and first initials only. No names, no
 * ids. Only check-ins (ATTENDED) count, on both sides: someone who booked and
 * never came was not "met".
 */

/** Most stamps sent; the passport shows the newest. */
export const PASSPORT_STAMP_LIMIT = 60;
const INITIALS_SHOWN = 6;

export type PassportStamp = {
  id: string;
  source: "table" | "meetup";
  title: string;
  /** dining | sports | movies | games | music | work */
  category: string;
  startsAt: string;
  area: string | null;
  coverImageUrl: string | null;
};

export type Passport = {
  stamps: PassportStamp[];
  /** Distinct neighbourhoods the stamps were in. */
  areas: string[];
  /** Stamps per category, most first. */
  categories: { category: string; count: number }[];
  peopleMet: number;
  /** First initials of a few people met, most recent plan first. */
  metInitials: string[];
};

export type StampRow = Omit<PassportStamp, "startsAt"> & { startsAt: Date };
export type MetRow = { userId: string; firstName: string | null; startsAt: Date };

/** Pure: turns attended plans and fellow attendees into the passport. */
export function buildPassport(stampRows: StampRow[], metRows: MetRow[], me: string): Passport {
  const stamps = [...stampRows]
    .sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime())
    .slice(0, PASSPORT_STAMP_LIMIT)
    .map((s) => ({ ...s, startsAt: s.startsAt.toISOString() }));

  const areas = [...new Set(stampRows.map((s) => s.area?.trim()).filter((a): a is string => Boolean(a)))].sort();

  const perCategory = new Map<string, number>();
  for (const s of stampRows) perCategory.set(s.category, (perCategory.get(s.category) ?? 0) + 1);
  const categories = [...perCategory.entries()]
    .map(([category, count]) => ({ category, count }))
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));

  const seen = new Set<string>();
  const metInitials: string[] = [];
  for (const row of [...metRows].sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime())) {
    if (row.userId === me || seen.has(row.userId)) continue;
    seen.add(row.userId);
    const initial = row.firstName?.trim().charAt(0).toUpperCase();
    if (initial && metInitials.length < INITIALS_SHOWN) metInitials.push(initial);
  }

  return { stamps, areas, categories, peopleMet: seen.size, metInitials };
}

export async function loadPassport(me: string): Promise<Passport> {
  const [bookings, registrations] = await Promise.all([
    prisma.booking.findMany({
      where: { userId: me, status: BookingStatus.ATTENDED },
      select: {
        tableId: true,
        table: {
          select: {
            id: true,
            title: true,
            startsAt: true,
            coverImageUrl: true,
            venue: { select: { name: true, area: true, coverImageUrl: true } },
          },
        },
      },
    }),
    prisma.meetupRegistration.findMany({
      where: { userId: me, status: MeetupRegistrationStatus.ATTENDED },
      select: {
        meetup: {
          select: {
            id: true,
            title: true,
            category: true,
            startsAt: true,
            area: true,
            coverImageUrl: true,
            venue: { select: { area: true, coverImageUrl: true } },
          },
        },
      },
    }),
  ]);

  // A table can carry several bookings by the same member: one stamp each.
  const tables = new Map(bookings.map((b) => [b.table.id, b.table]));
  const meetups = new Map(registrations.map((r) => [r.meetup.id, r.meetup]));

  const stampRows: StampRow[] = [
    ...[...tables.values()].map((t) => ({
      id: t.id,
      source: "table" as const,
      title: t.title?.trim() || `Supper at ${t.venue.name}`,
      category: "dining",
      startsAt: t.startsAt,
      area: t.venue.area ?? null,
      coverImageUrl: t.coverImageUrl ?? t.venue.coverImageUrl ?? null,
    })),
    ...[...meetups.values()].map((m) => ({
      id: m.id,
      source: "meetup" as const,
      title: m.title,
      category: m.category ?? "dining",
      startsAt: m.startsAt,
      area: m.area ?? m.venue?.area ?? null,
      coverImageUrl: m.coverImageUrl ?? m.venue?.coverImageUrl ?? null,
    })),
  ];

  const [tableMates, meetupMates] = await Promise.all([
    tables.size === 0
      ? []
      : prisma.booking.findMany({
          where: { tableId: { in: [...tables.keys()] }, status: BookingStatus.ATTENDED, userId: { not: me } },
          select: { userId: true, user: { select: { firstName: true } }, table: { select: { startsAt: true } } },
        }),
    meetups.size === 0
      ? []
      : prisma.meetupRegistration.findMany({
          where: { meetupId: { in: [...meetups.keys()] }, status: MeetupRegistrationStatus.ATTENDED, userId: { not: me } },
          select: { userId: true, user: { select: { firstName: true } }, meetup: { select: { startsAt: true } } },
        }),
  ]);

  const metRows: MetRow[] = [
    ...tableMates.map((b) => ({ userId: b.userId, firstName: b.user.firstName, startsAt: b.table.startsAt })),
    ...meetupMates.map((r) => ({ userId: r.userId, firstName: r.user.firstName, startsAt: r.meetup.startsAt })),
  ];

  return buildPassport(stampRows, metRows, me);
}
