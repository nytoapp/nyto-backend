import { MeetupRegistrationStatus, MeetupStatus } from "@prisma/client";
import { AppError } from "../middleware/errorHandler";
import { membersGroupSlug } from "./hosting/hostPlan";
import { LAUNCH_CITY } from "./hyderabadAreas";
import { prisma } from "./prisma";

/**
 * Clubs are the public face of a MeetupGroup: a page with a cover, stats,
 * past photos and the next plan. Following a club is group membership.
 */

const GALLERY_LIMIT = 9;
/** Show-up rate needs a few finished guests before it means anything. */
const MIN_GUESTS_FOR_RATE = 5;

export interface ClubStats {
  followers: number;
  outingsHosted: number;
  /** Percent of finished guests who checked in, or null below the minimum. */
  showUpPct: number | null;
}

/** Pure: show-up percent from finished registrations. */
export function showUpPct(attended: number, noShows: number): number | null {
  const total = attended + noShows;
  if (total < MIN_GUESTS_FOR_RATE) return null;
  return Math.round((attended / total) * 100);
}

const clubCard = {
  id: true,
  slug: true,
  name: true,
  tagline: true,
  description: true,
  interests: true,
  coverImageUrl: true,
  verified: true,
  _count: { select: { members: true } },
} as const;

/** Clubs that list publicly: active, not the members' system group. */
function listedWhere(city: string) {
  return { isActive: true, city, NOT: { slug: membersGroupSlug(city) } };
}

export async function listClubs(opts: { city?: string; userId?: string | null }) {
  const city = opts.city ?? LAUNCH_CITY;
  const [clubs, following] = await Promise.all([
    prisma.meetupGroup.findMany({
      where: listedWhere(city),
      select: clubCard,
      orderBy: [{ verified: "desc" }, { members: { _count: "desc" } }, { name: "asc" }],
    }),
    opts.userId
      ? prisma.meetupGroupMember.findMany({ where: { userId: opts.userId }, select: { groupId: true } })
      : Promise.resolve([]),
  ]);
  const followed = new Set(following.map((f) => f.groupId));
  return clubs.map((c) => ({
    id: c.id,
    slug: c.slug,
    name: c.name,
    tagline: c.tagline ?? c.description,
    interests: c.interests,
    coverImageUrl: c.coverImageUrl,
    verified: c.verified,
    followers: c._count.members,
    following: followed.has(c.id),
  }));
}

export async function clubProfile(opts: { idOrSlug: string; userId?: string | null; now?: Date }) {
  const now = opts.now ?? new Date();
  const club = await prisma.meetupGroup.findFirst({
    where: { isActive: true, OR: [{ id: opts.idOrSlug }, { slug: opts.idOrSlug }] },
    select: { ...clubCard, city: true, latestUpdate: true, latestUpdateAt: true },
  });
  if (!club || club.slug === membersGroupSlug(club.city)) throw new AppError("Club not found", 404);

  const [past, next, finished, following] = await Promise.all([
    prisma.meetup.findMany({
      where: { groupId: club.id, startsAt: { lt: now }, status: { in: [MeetupStatus.PUBLISHED, MeetupStatus.COMPLETED] } },
      select: { coverImageUrl: true, photoUrls: true },
      orderBy: { startsAt: "desc" },
    }),
    prisma.meetup.findFirst({
      where: { groupId: club.id, status: MeetupStatus.PUBLISHED, startsAt: { gt: now } },
      select: { id: true, title: true, startsAt: true, publicLocation: true, coverImageUrl: true, ticketAmount: true },
      orderBy: { startsAt: "asc" },
    }),
    prisma.meetupRegistration.groupBy({
      by: ["status"],
      where: {
        meetup: { groupId: club.id },
        status: { in: [MeetupRegistrationStatus.ATTENDED, MeetupRegistrationStatus.NO_SHOW] },
      },
      _count: { _all: true },
    }),
    opts.userId
      ? prisma.meetupGroupMember.count({ where: { groupId: club.id, userId: opts.userId } })
      : Promise.resolve(0),
  ]);

  const countOf = (s: MeetupRegistrationStatus) => finished.find((f) => f.status === s)?._count._all ?? 0;
  const gallery = [
    ...new Set(past.flatMap((m) => [...m.photoUrls, m.coverImageUrl]).filter((u): u is string => Boolean(u))),
  ].slice(0, GALLERY_LIMIT);

  const stats: ClubStats = {
    followers: club._count.members,
    outingsHosted: past.length,
    showUpPct: showUpPct(countOf(MeetupRegistrationStatus.ATTENDED), countOf(MeetupRegistrationStatus.NO_SHOW)),
  };

  return {
    id: club.id,
    slug: club.slug,
    name: club.name,
    tagline: club.tagline,
    description: club.description,
    interests: club.interests,
    coverImageUrl: club.coverImageUrl,
    verified: club.verified,
    following: following > 0,
    stats,
    gallery,
    latestUpdate: club.latestUpdate ? { body: club.latestUpdate, at: club.latestUpdateAt } : null,
    nextPlan: next
      ? {
          id: next.id,
          source: "meetup" as const,
          title: next.title,
          startsAt: next.startsAt,
          venueName: next.publicLocation,
          coverImageUrl: next.coverImageUrl,
          price: next.ticketAmount,
        }
      : null,
  };
}

export async function setFollowing(opts: { clubId: string; userId: string; follow: boolean }) {
  const club = await prisma.meetupGroup.findUnique({ where: { id: opts.clubId }, select: { isActive: true } });
  if (!club?.isActive) throw new AppError("Club not found", 404);
  if (opts.follow) {
    await prisma.meetupGroupMember.upsert({
      where: { groupId_userId: { groupId: opts.clubId, userId: opts.userId } },
      create: { groupId: opts.clubId, userId: opts.userId },
      update: {},
    });
  } else {
    await prisma.meetupGroupMember.deleteMany({ where: { groupId: opts.clubId, userId: opts.userId } });
  }
  const followers = await prisma.meetupGroupMember.count({ where: { groupId: opts.clubId } });
  return { following: opts.follow, followers };
}
