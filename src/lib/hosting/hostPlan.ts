import {
  HostApplicationStatus,
  MeetupKind,
  MeetupRegistrationStatus,
  MeetupStatus,
  PlanHostType,
  type Prisma,
} from "@prisma/client";
import { AppError } from "../../middleware/errorHandler";
import { LAUNCH_CITY } from "../hyderabadAreas";
import { prisma } from "../prisma";
import { checkHostPlan, defaultCover, minGuestsFor, TIER_LIMITS, type HostPlanInput, type HostTier } from "./rules";

/** Every member-hosted plan in a city lives in one system group. */
export function membersGroupSlug(city: string): string {
  return `members-${city.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
}

export interface HostProfile {
  tier: HostTier;
  /** The organizer's club, if they run one. */
  club: { id: string; name: string; slug: string } | null;
  liveCount: number;
}

/**
 * What a user may host. An organizer is anyone with an approved host
 * application or a club they own; everyone else is a member.
 */
export async function hostProfileFor(userId: string, now = new Date()): Promise<HostProfile> {
  const [approved, club, liveCount] = await Promise.all([
    prisma.hostApplication.count({ where: { userId, status: HostApplicationStatus.APPROVED } }),
    prisma.meetupGroup.findFirst({
      where: { ownerUserId: userId, isActive: true },
      select: { id: true, name: true, slug: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.meetup.count({
      where: { hostUserId: userId, status: MeetupStatus.PUBLISHED, startsAt: { gt: now } },
    }),
  ]);
  return { tier: approved > 0 || club ? "organizer" : "member", club, liveCount };
}

async function ensureMembersGroup(tx: Prisma.TransactionClient, city: string) {
  const slug = membersGroupSlug(city);
  return tx.meetupGroup.upsert({
    where: { slug },
    create: {
      slug,
      name: `${city} members`,
      city,
      description: "Plans hosted by NYTO members.",
    },
    update: {},
    select: { id: true },
  });
}

/**
 * Publish a plan. It goes live straight away: members can report a plan
 * and NYTO ops can unpublish it.
 */
export async function publishHostedPlan(opts: {
  userId: string;
  input: HostPlanInput;
  city?: string;
  now?: Date;
}) {
  const now = opts.now ?? new Date();
  const city = opts.city ?? LAUNCH_CITY;
  const { input } = opts;
  const profile = await hostProfileFor(opts.userId, now);
  const problems = checkHostPlan(input, profile.tier, profile.liveCount, now);
  if (problems.length) {
    throw new AppError(problems[0].message, 422);
  }

  const host = await prisma.user.findUnique({
    where: { id: opts.userId },
    select: { firstName: true },
  });
  if (!host) throw new AppError("User not found", 404);

  return prisma.$transaction(async (tx) => {
    // One publish at a time per host, then recount inside the lock, so two
    // quick taps can't both slip under the live-plan limit.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"host-publish:" + opts.userId}))`;
    const liveNow = await tx.meetup.count({
      where: { hostUserId: opts.userId, status: MeetupStatus.PUBLISHED, startsAt: { gt: now } },
    });
    const late = checkHostPlan(input, profile.tier, liveNow, now);
    if (late.length) throw new AppError(late[0].message, 422);

    const group = profile.club ?? (await ensureMembersGroup(tx, city));
    // Without a poster, rotate the category photos across this host's plans.
    const coverImageUrl =
      input.coverImageUrl ??
      defaultCover(input.category, await tx.meetup.count({ where: { hostUserId: opts.userId, category: input.category } }));
    return tx.meetup.create({
      data: {
        groupId: group.id,
        kind: input.price > 0 ? MeetupKind.PAID : MeetupKind.FREE,
        status: MeetupStatus.PUBLISHED,
        mode: input.mode,
        hostType: profile.tier === "organizer" ? PlanHostType.COMMUNITY : PlanHostType.MEMBER,
        hostUserId: opts.userId,
        hostLabel: profile.club?.name ?? host.firstName ?? "A NYTO member",
        title: input.title,
        description: input.description ?? null,
        category: input.category,
        area: input.area,
        publicLocation: input.venueName,
        startsAt: input.startsAt,
        endsAt: input.endsAt ?? null,
        capacity: input.spots,
        minGuests: minGuestsFor(input.spots),
        ticketAmount: input.price,
        coverImageUrl,
        // Only dining says what is served.
        dietary: input.category === "dining" ? (input.dietary ?? null) : null,
      },
      select: { id: true, title: true, startsAt: true, mode: true },
    });
  });
}

/**
 * Cancel a plan you host before it starts. Every guest's spot is cancelled so
 * their pass shows it. A paid plan with paying guests needs refunds, which
 * NYTO support handles, so the host can't cancel it alone. A guest still in
 * checkout loses their hold; if their payment lands afterwards it is refunded
 * automatically (see settleRazorpayPayment).
 */
export async function cancelHostedPlan(opts: { userId: string; meetupId: string }) {
  await prisma.$transaction(async (tx) => {
    // Same row lock as joining and paying, so nobody can complete a payment
    // between our checks and the cancellation.
    await tx.$queryRaw`SELECT id FROM meetups WHERE id = ${opts.meetupId} FOR UPDATE`;
    const meetup = await tx.meetup.findUnique({
      where: { id: opts.meetupId },
      select: { hostUserId: true, status: true, startsAt: true, ticketAmount: true },
    });
    if (!meetup || meetup.hostUserId !== opts.userId) throw new AppError("Plan not found", 404);
    if (meetup.status !== MeetupStatus.PUBLISHED) throw new AppError("This plan is not live", 409);
    if (meetup.startsAt.getTime() <= Date.now()) throw new AppError("This plan has already started", 409);

    if (meetup.ticketAmount > 0) {
      const paidGuests = await tx.meetupRegistration.count({
        where: { meetupId: opts.meetupId, status: MeetupRegistrationStatus.CONFIRMED },
      });
      if (paidGuests > 0) {
        throw new AppError("Guests have paid for this plan. Message NYTO to cancel it.", 409);
      }
    }

    const now = new Date();
    await tx.meetup.update({ where: { id: opts.meetupId }, data: { status: MeetupStatus.CANCELLED } });
    await tx.meetupRegistration.updateMany({
      where: {
        meetupId: opts.meetupId,
        status: { in: [MeetupRegistrationStatus.CONFIRMED, MeetupRegistrationStatus.PENDING_PAYMENT] },
      },
      data: { status: MeetupRegistrationStatus.CANCELLED, cancelledAt: now, cancelReason: "Host cancelled the plan" },
    });
  });
}

export { TIER_LIMITS };
