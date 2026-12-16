import { MeetupRegistrationStatus, MeetupStatus } from "@prisma/client";
import { AppError } from "../../middleware/errorHandler";
import { prisma } from "../prisma";
import { hostProfileFor } from "./hostPlan";

/**
 * Everything a host does after publishing: see who is coming, check guests
 * in at the door, and see how each plan is doing.
 */

/** The door opens this long before the start... */
export const CHECK_IN_OPENS_MS = 2 * 3_600_000;
/** ...and closes this long after it. */
export const CHECK_IN_CLOSES_MS = 6 * 3_600_000;

const GOING: MeetupRegistrationStatus[] = [
  MeetupRegistrationStatus.CONFIRMED,
  MeetupRegistrationStatus.ATTENDED,
  MeetupRegistrationStatus.NO_SHOW,
];

export type DoorState = "notYet" | "open" | "closed";

/** Pure: whether the door is open for a plan starting at [startsAt]. */
export function doorState(startsAt: Date, now: Date): DoorState {
  const t = now.getTime();
  if (t < startsAt.getTime() - CHECK_IN_OPENS_MS) return "notYet";
  if (t > startsAt.getTime() + CHECK_IN_CLOSES_MS) return "closed";
  return "open";
}

async function ownedPlan(userId: string, meetupId: string) {
  const plan = await prisma.meetup.findUnique({
    where: { id: meetupId },
    select: {
      id: true,
      title: true,
      startsAt: true,
      status: true,
      capacity: true,
      minGuests: true,
      ticketAmount: true,
      publicLocation: true,
      area: true,
      category: true,
      coverImageUrl: true,
      mode: true,
      hostUserId: true,
    },
  });
  // Same answer for "missing" and "not yours", so ids can't be probed.
  if (!plan || plan.hostUserId !== userId) throw new AppError("Plan not found", 404);
  return plan;
}

export async function hostedPlanDetail(opts: { userId: string; meetupId: string; now?: Date }) {
  const now = opts.now ?? new Date();
  const plan = await ownedPlan(opts.userId, opts.meetupId);
  const regs = await prisma.meetupRegistration.findMany({
    where: { meetupId: plan.id, status: { in: GOING } },
    select: {
      id: true,
      seats: true,
      status: true,
      checkedInAt: true,
      createdAt: true,
      user: { select: { firstName: true, verificationStatus: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  const guests = regs.map((r) => ({
    registrationId: r.id,
    firstName: r.user.firstName ?? "Guest",
    verified: r.user.verificationStatus === "APPROVED",
    seats: r.seats,
    checkedIn: r.status === MeetupRegistrationStatus.ATTENDED,
    joinedAt: r.createdAt,
  }));
  return {
    plan: {
      id: plan.id,
      title: plan.title,
      startsAt: plan.startsAt,
      cancelled: plan.status === MeetupStatus.CANCELLED,
      capacity: plan.capacity,
      minGuests: plan.minGuests,
      price: plan.ticketAmount,
      venueName: plan.publicLocation,
      area: plan.area,
      category: plan.category,
      coverImageUrl: plan.coverImageUrl,
      mode: plan.mode,
    },
    door: doorState(plan.startsAt, now),
    guests,
    totals: {
      seats: guests.reduce((n, g) => n + g.seats, 0),
      checkedInSeats: guests.filter((g) => g.checkedIn).reduce((n, g) => n + g.seats, 0),
    },
  };
}

/**
 * Check a guest in at the door, by the code on their pass or by tapping
 * their name. Repeating a check-in is harmless.
 */
export async function hostCheckIn(opts: {
  userId: string;
  meetupId: string;
  code?: string;
  registrationId?: string;
  now?: Date;
}) {
  const now = opts.now ?? new Date();
  const plan = await ownedPlan(opts.userId, opts.meetupId);
  if (plan.status !== MeetupStatus.PUBLISHED) throw new AppError("This plan is not live", 409);
  const door = doorState(plan.startsAt, now);
  if (door === "notYet") throw new AppError("Check-in opens 2 hours before the start", 409);
  if (door === "closed") throw new AppError("Check-in has closed for this plan", 409);

  const reg = await prisma.meetupRegistration.findFirst({
    where: opts.code
      ? { checkInCode: opts.code.trim().toUpperCase() }
      : { id: opts.registrationId ?? "" },
    select: { id: true, meetupId: true, status: true, seats: true, user: { select: { firstName: true } } },
  });
  if (!reg || reg.meetupId !== plan.id) throw new AppError("That pass isn’t for this plan", 404);
  if (reg.status === MeetupRegistrationStatus.CANCELLED) throw new AppError("This booking was cancelled", 409);
  if (reg.status === MeetupRegistrationStatus.PENDING_PAYMENT) throw new AppError("This booking isn’t paid", 409);

  const already = reg.status === MeetupRegistrationStatus.ATTENDED;
  if (!already) {
    await prisma.meetupRegistration.update({
      where: { id: reg.id },
      data: { status: MeetupRegistrationStatus.ATTENDED, checkedInAt: now },
    });
  }
  return { registrationId: reg.id, firstName: reg.user.firstName ?? "Guest", seats: reg.seats, alreadyCheckedIn: already };
}

/** The Organizer side of Profile: club, tier and how each plan is doing. */
export async function hostOverview(opts: { userId: string; now?: Date }) {
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const [profile, plans] = await Promise.all([
    hostProfileFor(opts.userId, now),
    prisma.meetup.findMany({
      where: { hostUserId: opts.userId, startsAt: { gt: since }, status: { in: [MeetupStatus.PUBLISHED, MeetupStatus.COMPLETED] } },
      select: {
        id: true,
        title: true,
        startsAt: true,
        capacity: true,
        ticketAmount: true,
        coverImageUrl: true,
        category: true,
        registrations: { where: { status: { in: GOING } }, select: { seats: true, status: true } },
      },
      orderBy: { startsAt: "asc" },
    }),
  ]);
  const followers = profile.club
    ? await prisma.meetupGroupMember.count({ where: { groupId: profile.club.id } })
    : 0;
  const rows = plans.map((p) => {
    const sold = p.registrations.reduce((n, r) => n + r.seats, 0);
    const checkedIn = p.registrations
      .filter((r) => r.status === MeetupRegistrationStatus.ATTENDED)
      .reduce((n, r) => n + r.seats, 0);
    return {
      id: p.id,
      title: p.title,
      startsAt: p.startsAt,
      capacity: p.capacity,
      price: p.ticketAmount,
      coverImageUrl: p.coverImageUrl,
      category: p.category,
      sold,
      checkedIn,
      door: doorState(p.startsAt, now),
    };
  });
  return {
    tier: profile.tier,
    club: profile.club ? { ...profile.club, followers } : null,
    liveCount: profile.liveCount,
    // A started plan stays current while its door is open, so the host can still check guests in.
    upcoming: rows.filter((r) => r.door !== "closed"),
    recent: rows.filter((r) => r.door === "closed").reverse(),
  };
}
