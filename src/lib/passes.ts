import { BookingStatus, MeetupRegistrationStatus } from "@prisma/client";
import { prisma } from "./prisma";
import { cancelTerms, type CancelTerms } from "./cancellationPolicy";
import { categoryFrom } from "./explore/repository";
import type { PlanCategory } from "./explore/types";
import { computeChatWindow } from "./tableChat";

/**
 * Passes: every table booking and meetup spot a member holds, as one list.
 * Upcoming = confirmed and not yet over. Past = attended, missed, cancelled,
 * or confirmed and over. Hosted = meetups the member runs.
 */
export type PassStatus = "CONFIRMED" | "ATTENDED" | "NO_SHOW" | "CANCELLED";

export type Pass = {
  /** Booking or registration id: what Manage → Cancel acts on. */
  id: string;
  source: "table" | "meetup";
  planId: string;
  title: string;
  category: PlanCategory;
  coverImageUrl: string | null;
  place: string;
  startsAt: string;
  endsAt: string;
  status: PassStatus;
  code: string | null;
  seats: number;
  /** Seats a squad closed off so no stranger joins. */
  lockedSeats: number;
  /** Rupees charged; 0 for free plans. */
  paid: number;
  /** Set once a cancelled pass has money coming back. */
  refund: { amount: number; done: boolean } | null;
  checkedIn: boolean;
  /** Meetups only: the host has sent this guest a ticket. */
  ticketSent?: boolean;
  /** Present while the pass can still be managed. */
  cancel: CancelTerms | null;
};

export type HostedPlan = {
  planId: string;
  title: string;
  category: PlanCategory;
  coverImageUrl: string | null;
  startsAt: string;
  status: string;
  /** Where the plan is in time, so the card can say "Live now" or "Ended". */
  phase: HostedPhase;
  sold: number;
  capacity: number;
};

export type HostedPhase = "UPCOMING" | "LIVE" | "ENDED";

const PHASE_RANK: Record<HostedPhase, number> = {
  LIVE: 0,
  UPCOMING: 1,
  ENDED: 2,
};

/** Live first, then the next one up, then the most recent past ones. */
export function sortHosted(plans: HostedPlan[]): HostedPlan[] {
  return [...plans].sort(
    (a, b) =>
      PHASE_RANK[a.phase] - PHASE_RANK[b.phase] ||
      (a.phase === "ENDED"
        ? b.startsAt.localeCompare(a.startsAt)
        : a.startsAt.localeCompare(b.startsAt)),
  );
}

const HISTORY_LIMIT = 60;

function refundOf(
  status: PassStatus,
  payment: {
    amount: number;
    refundAmount: number | null;
    status: string;
  } | null,
): Pass["refund"] {
  if (status !== "CANCELLED" || !payment) return null;
  if (payment.status !== "CAPTURED" && payment.status !== "REFUNDED")
    return null;
  const amount = Math.min(
    payment.refundAmount ?? payment.amount,
    payment.amount,
  );
  return amount > 0 ? { amount, done: payment.status === "REFUNDED" } : null;
}

export async function listPasses(me: string, now = new Date()) {
  const [bookings, registrations, hosted] = await Promise.all([
    prisma.booking.findMany({
      where: { userId: me, status: { not: BookingStatus.PENDING_PAYMENT } },
      orderBy: { createdAt: "desc" },
      take: HISTORY_LIMIT,
      select: {
        id: true,
        status: true,
        seatsBooked: true,
        lockedSeats: true,
        amountPaid: true,
        checkInCode: true,
        checkedInAt: true,
        payment: { select: { amount: true, refundAmount: true, status: true } },
        table: {
          select: {
            id: true,
            title: true,
            startsAt: true,
            status: true,
            coverImageUrl: true,
            venue: { select: { name: true, area: true, coverImageUrl: true } },
          },
        },
      },
    }),
    prisma.meetupRegistration.findMany({
      where: {
        userId: me,
        status: { not: MeetupRegistrationStatus.PENDING_PAYMENT },
      },
      orderBy: { createdAt: "desc" },
      take: HISTORY_LIMIT,
      select: {
        id: true,
        status: true,
        seats: true,
        amountPaid: true,
        checkInCode: true,
        checkedInAt: true,
        ticketSentAt: true,
        payment: { select: { amount: true, refundAmount: true, status: true } },
        meetup: {
          select: {
            id: true,
            title: true,
            category: true,
            startsAt: true,
            endsAt: true,
            status: true,
            coverImageUrl: true,
            publicLocation: true,
            venue: { select: { name: true, area: true, coverImageUrl: true } },
          },
        },
      },
    }),
    prisma.meetup.findMany({
      where: {
        hostUserId: me,
        status: { in: ["DRAFT", "PUBLISHED", "COMPLETED"] },
      },
      orderBy: { startsAt: "desc" },
      take: HISTORY_LIMIT,
      select: {
        id: true,
        title: true,
        category: true,
        coverImageUrl: true,
        startsAt: true,
        endsAt: true,
        status: true,
        capacity: true,
        registrations: {
          where: { status: { in: ["CONFIRMED", "ATTENDED"] } },
          select: { seats: true },
        },
      },
    }),
  ]);

  const passes: Pass[] = [
    ...bookings.map((b): Pass => {
      const t = b.table;
      const window = computeChatWindow(
        { startsAt: t.startsAt, cancelled: t.status === "CANCELLED" },
        now,
      );
      const status = b.status as PassStatus;
      const paid =
        b.payment?.status === "CAPTURED" || b.payment?.status === "REFUNDED"
          ? b.payment.amount
          : (b.amountPaid ?? 0);
      return {
        id: b.id,
        source: "table",
        planId: t.id,
        title: t.title ?? t.venue.name,
        category: "dining",
        coverImageUrl: t.coverImageUrl ?? t.venue.coverImageUrl,
        place: [t.venue.area, t.venue.name].filter(Boolean).join(" · "),
        startsAt: t.startsAt.toISOString(),
        endsAt: window.eventEndsAt,
        status,
        code: b.checkInCode,
        seats: b.seatsBooked,
        lockedSeats: b.lockedSeats,
        paid,
        refund: refundOf(status, b.payment),
        checkedIn: b.checkedInAt !== null,
        cancel:
          status === "CONFIRMED"
            ? cancelTerms({ startsAt: t.startsAt, paid, now })
            : null,
      };
    }),
    ...registrations.map((r): Pass => {
      const m = r.meetup;
      const window = computeChatWindow(
        {
          startsAt: m.startsAt,
          endsAt: m.endsAt,
          cancelled: m.status === "CANCELLED",
        },
        now,
      );
      const status = r.status as PassStatus;
      const paid =
        r.payment?.status === "CAPTURED" || r.payment?.status === "REFUNDED"
          ? r.payment.amount
          : (r.amountPaid ?? 0);
      return {
        id: r.id,
        source: "meetup",
        planId: m.id,
        title: m.title,
        category: categoryFrom(m.category, m.title),
        coverImageUrl: m.coverImageUrl ?? m.venue?.coverImageUrl ?? null,
        place: m.venue
          ? [m.venue.area, m.venue.name].filter(Boolean).join(" · ")
          : m.publicLocation,
        startsAt: m.startsAt.toISOString(),
        endsAt: window.eventEndsAt,
        status,
        code: r.checkInCode,
        seats: r.seats,
        lockedSeats: 0,
        paid,
        refund: refundOf(status, r.payment),
        checkedIn: r.checkedInAt !== null,
        ticketSent: r.ticketSentAt !== null,
        cancel:
          status === "CONFIRMED"
            ? cancelTerms({ startsAt: m.startsAt, paid, now })
            : null,
      };
    }),
  ];

  const isUpcoming = (p: Pass) =>
    p.status === "CONFIRMED" && new Date(p.endsAt) > now;
  // A checkout left unpaid is cancelled too, but it never became a pass:
  // passes get their entry code on confirmation, so no code means no pass.
  const wasEverAPass = (p: Pass) => p.status !== "CANCELLED" || p.code !== null;
  const upcoming = passes
    .filter(isUpcoming)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const past = passes
    .filter((p) => !isUpcoming(p) && wasEverAPass(p))
    // A plan that is over can no longer be managed.
    .map((p) => ({ ...p, cancel: null }))
    .sort((a, b) => b.startsAt.localeCompare(a.startsAt));

  const hostedPlans: HostedPlan[] = hosted.map((m) => {
    const ends = new Date(
      computeChatWindow(
        { startsAt: m.startsAt, endsAt: m.endsAt, cancelled: false },
        now,
      ).eventEndsAt,
    );
    const phase: HostedPhase =
      m.status === "COMPLETED" || now >= ends
        ? "ENDED"
        : now >= m.startsAt
          ? "LIVE"
          : "UPCOMING";
    return {
      planId: m.id,
      title: m.title,
      category: categoryFrom(m.category, m.title),
      coverImageUrl: m.coverImageUrl,
      startsAt: m.startsAt.toISOString(),
      status: m.status,
      phase,
      sold: m.registrations.reduce((n, r) => n + r.seats, 0),
      capacity: m.capacity,
    };
  });

  return { upcoming, past, hosted: sortHosted(hostedPlans) };
}

// ── Profile stats ──────────────────────────────────────────────────────────

/** Below this many finished plans a percentage means little: none is shown. */
export const RELIABILITY_MIN_PLANS = 3;

export function reliabilityPct(
  attended: number,
  noShows: number,
): number | null {
  const finished = attended + noShows;
  if (finished < RELIABILITY_MIN_PLANS) return null;
  return Math.round((attended / finished) * 100);
}

export async function profileStats(me: string) {
  const [user, bookingCounts, regCounts] = await Promise.all([
    prisma.user.findUniqueOrThrow({
      where: { id: me },
      select: { currentStreak: true },
    }),
    prisma.booking.groupBy({
      by: ["status"],
      where: { userId: me, status: { in: ["ATTENDED", "NO_SHOW"] } },
      _count: { _all: true },
    }),
    prisma.meetupRegistration.groupBy({
      by: ["status"],
      where: { userId: me, status: { in: ["ATTENDED", "NO_SHOW"] } },
      _count: { _all: true },
    }),
  ]);
  let attended = 0;
  let noShows = 0;
  for (const row of [...bookingCounts, ...regCounts]) {
    if (row.status === "ATTENDED") attended += row._count._all;
    else noShows += row._count._all;
  }
  return {
    outingsAttended: attended,
    streak: user.currentStreak,
    reliabilityPct: reliabilityPct(attended, noShows),
    reliabilityNeeds: Math.max(RELIABILITY_MIN_PLANS - attended - noShows, 0),
  };
}

/** The viewer's own confirmed pass for one plan, for "You're going ✓". */
export async function myPassFor(
  source: "table" | "meetup",
  planId: string,
  userId: string,
): Promise<{ id: string; code: string | null; seats: number } | null> {
  if (source === "table") {
    const b = await prisma.booking.findFirst({
      where: {
        tableId: planId,
        userId,
        status: { in: [BookingStatus.CONFIRMED, BookingStatus.ATTENDED] },
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, checkInCode: true, seatsBooked: true },
    });
    return b ? { id: b.id, code: b.checkInCode, seats: b.seatsBooked } : null;
  }
  const r = await prisma.meetupRegistration.findFirst({
    where: {
      meetupId: planId,
      userId,
      status: {
        in: [
          MeetupRegistrationStatus.CONFIRMED,
          MeetupRegistrationStatus.ATTENDED,
        ],
      },
    },
    select: { id: true, checkInCode: true, seats: true },
  });
  return r ? { id: r.id, code: r.checkInCode, seats: r.seats } : null;
}
