import {
  MeetupKind,
  MeetupRegistrationStatus,
  MeetupStatus,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  type Prisma,
} from "@prisma/client";
import { prisma } from "./prisma";
import { generateCheckInCode } from "./checkInCode";
import { moneyFor } from "./pricing";
import { AppError } from "../middleware/errorHandler";

type Tx = Prisma.TransactionClient;

const HOLDING: MeetupRegistrationStatus[] = [
  MeetupRegistrationStatus.PENDING_PAYMENT,
  MeetupRegistrationStatus.CONFIRMED,
  MeetupRegistrationStatus.ATTENDED,
];

const PENDING_PAYMENT_TTL_MS = 15 * 60 * 1000;

export function meetupMoney(ticketAmount: number, seats = 1) {
  if (ticketAmount <= 0) {
    return { seatSubtotal: 0, gst: 0, total: 0 };
  }
  return moneyFor(ticketAmount, seats);
}

async function uniqueMeetupCheckInCode(tx: Tx): Promise<string> {
  let code = generateCheckInCode();
  for (let i = 0; i < 5; i++) {
    const clashBooking = await tx.booking.findUnique({
      where: { checkInCode: code },
      select: { id: true },
    });
    const clashMeetup = await tx.meetupRegistration.findUnique({
      where: { checkInCode: code },
      select: { id: true },
    });
    if (!clashBooking && !clashMeetup) return code;
    code = generateCheckInCode();
  }
  return code;
}

export async function expireStaleMeetupHolds(opts?: {
  userId?: string;
  registrationIds?: string[];
}) {
  const cutoff = new Date(Date.now() - PENDING_PAYMENT_TTL_MS);
  await prisma.meetupRegistration.updateMany({
    where: {
      status: MeetupRegistrationStatus.PENDING_PAYMENT,
      createdAt: { lt: cutoff },
      ...(opts?.userId ? { userId: opts.userId } : {}),
      ...(opts?.registrationIds
        ? { id: { in: opts.registrationIds } }
        : {}),
    },
    data: {
      status: MeetupRegistrationStatus.CANCELLED,
      cancelledAt: new Date(),
      cancelReason: "Payment hold expired",
    },
  });
}

export function seatsHoldingMeetup(
  registrations: { status: MeetupRegistrationStatus; seats: number }[],
) {
  return registrations
    .filter((r) => HOLDING.includes(r.status))
    .reduce((sum, r) => sum + r.seats, 0);
}

function publicMeetupShape(
  meetup: {
    id: string;
    groupId: string;
    kind: MeetupKind;
    status: MeetupStatus;
    title: string;
    description: string | null;
    category: string | null;
    startsAt: Date;
    endsAt: Date | null;
    capacity: number;
    publicLocation: string;
    exactLocation: string | null;
    venueId: string | null;
    hostUserId: string | null;
    hostLabel: string | null;
    ticketAmount: number;
    currency: string;
    group?: { id: string; name: string; slug: string } | null;
    venue?: { id: string; name: string; area: string | null; city: string } | null;
  },
  opts: {
    seatsTaken: number;
    revealExact: boolean;
    myRegistration?: unknown;
  },
) {
  return {
    id: meetup.id,
    groupId: meetup.groupId,
    kind: meetup.kind,
    status: meetup.status,
    title: meetup.title,
    description: meetup.description,
    category: meetup.category,
    startsAt: meetup.startsAt,
    endsAt: meetup.endsAt,
    capacity: meetup.capacity,
    seatsTaken: opts.seatsTaken,
    seatsLeft: Math.max(0, meetup.capacity - opts.seatsTaken),
    publicLocation: meetup.publicLocation,
    exactLocation: opts.revealExact ? meetup.exactLocation : null,
    venueId: meetup.venueId,
    hostUserId: meetup.hostUserId,
    hostLabel: meetup.hostLabel,
    ticketAmount: meetup.ticketAmount,
    currency: meetup.currency,
    pricing: meetupMoney(meetup.ticketAmount, 1),
    group: meetup.group ?? undefined,
    venue: meetup.venue ?? undefined,
    myRegistration: opts.myRegistration ?? null,
  };
}

export async function serializeMeetupForUser(
  meetupId: string,
  userId?: string,
) {
  const meetup = await prisma.meetup.findUnique({
    where: { id: meetupId },
    include: {
      group: { select: { id: true, name: true, slug: true } },
      venue: { select: { id: true, name: true, area: true, city: true } },
      registrations: {
        where: { status: { in: HOLDING } },
        select: { status: true, seats: true, userId: true },
      },
    },
  });
  if (!meetup) throw new AppError("Meetup not found", 404);

  const seatsTaken = seatsHoldingMeetup(meetup.registrations);
  let myRegistration = null as Awaited<
    ReturnType<typeof prisma.meetupRegistration.findFirst>
  >;
  if (userId) {
    myRegistration = await prisma.meetupRegistration.findUnique({
      where: { meetupId_userId: { meetupId, userId } },
      include: { payment: true },
    });
  }
  const revealExact =
    myRegistration?.status === MeetupRegistrationStatus.CONFIRMED ||
    myRegistration?.status === MeetupRegistrationStatus.ATTENDED;

  return publicMeetupShape(meetup, {
    seatsTaken,
    revealExact: Boolean(revealExact),
    myRegistration,
  });
}

/** Create or resume registration. Free confirms immediately; paid holds pending. */
export async function registerForMeetup(opts: {
  meetupId: string;
  userId: string;
  verificationApproved: boolean;
}) {
  await expireStaleMeetupHolds({ userId: opts.userId });

  if (!opts.verificationApproved) {
    throw new AppError("Identity verification required before RSVP", 403);
  }

  return prisma.$transaction(async (tx) => {
    const meetup = await tx.meetup.findUnique({
      where: { id: opts.meetupId },
      include: {
        registrations: {
          where: { status: { in: HOLDING } },
          select: { id: true, userId: true, status: true, seats: true },
        },
      },
    });
    if (!meetup) throw new AppError("Meetup not found", 404);
    if (meetup.status !== MeetupStatus.PUBLISHED) {
      throw new AppError("Meetup is not open for registration", 409);
    }
    if (meetup.startsAt.getTime() <= Date.now()) {
      throw new AppError("Meetup has already started", 409);
    }

    const existing = await tx.meetupRegistration.findUnique({
      where: {
        meetupId_userId: { meetupId: opts.meetupId, userId: opts.userId },
      },
      include: { payment: true },
    });

    if (
      existing &&
      (existing.status === MeetupRegistrationStatus.CONFIRMED ||
        existing.status === MeetupRegistrationStatus.ATTENDED)
    ) {
      return { registration: existing, created: false as const };
    }

    const taken = seatsHoldingMeetup(
      meetup.registrations.filter((r) => r.userId !== opts.userId),
    );
    if (taken + 1 > meetup.capacity) {
      throw new AppError("Meetup is full", 409);
    }

    const isFree = meetup.kind === MeetupKind.FREE || meetup.ticketAmount <= 0;
    const checkInCode = isFree
      ? await uniqueMeetupCheckInCode(tx)
      : null;

    if (existing) {
      const registration = await tx.meetupRegistration.update({
        where: { id: existing.id },
        data: {
          status: isFree
            ? MeetupRegistrationStatus.CONFIRMED
            : MeetupRegistrationStatus.PENDING_PAYMENT,
          seats: 1,
          amountPaid: isFree ? 0 : null,
          paidAt: isFree ? new Date() : null,
          checkInCode: isFree ? checkInCode : existing.checkInCode,
          cancelledAt: null,
          cancelReason: null,
        },
        include: { payment: true },
      });
      return { registration, created: false as const };
    }

    const registration = await tx.meetupRegistration.create({
      data: {
        meetupId: opts.meetupId,
        userId: opts.userId,
        status: isFree
          ? MeetupRegistrationStatus.CONFIRMED
          : MeetupRegistrationStatus.PENDING_PAYMENT,
        seats: 1,
        amountPaid: isFree ? 0 : null,
        paidAt: isFree ? new Date() : null,
        checkInCode,
      },
      include: { payment: true },
    });
    return { registration, created: true as const };
  });
}

export async function captureMeetupPayment(opts: {
  registrationId: string;
  userId: string;
  provider: PaymentProvider;
  providerRef: string;
  method: PaymentMethod;
}) {
  await expireStaleMeetupHolds({ registrationIds: [opts.registrationId] });

  const reg = await prisma.meetupRegistration.findUnique({
    where: { id: opts.registrationId },
    include: { meetup: true, payment: true },
  });
  if (!reg) throw new AppError("Registration not found", 404);
  if (reg.userId !== opts.userId) throw new AppError("Forbidden", 403);

  if (reg.status === MeetupRegistrationStatus.CONFIRMED) {
    if (
      reg.payment?.providerRef === opts.providerRef ||
      (reg.payment?.status === PaymentStatus.CAPTURED &&
        reg.payment.providerRef)
    ) {
      return {
        registration: reg,
        pricing: meetupMoney(reg.meetup.ticketAmount, reg.seats),
        checkInCode: reg.checkInCode,
        alreadyCaptured: true as const,
      };
    }
    throw new AppError("Registration is already paid");
  }

  if (reg.status !== MeetupRegistrationStatus.PENDING_PAYMENT) {
    throw new AppError("Registration is not awaiting payment");
  }

  const money = meetupMoney(reg.meetup.ticketAmount, reg.seats);

  const updated = await prisma.$transaction(async (tx) => {
    const holding = await tx.meetupRegistration.findMany({
      where: {
        meetupId: reg.meetupId,
        status: { in: HOLDING },
        id: { not: reg.id },
      },
      select: { status: true, seats: true },
    });
    if (seatsHoldingMeetup(holding) + reg.seats > reg.meetup.capacity) {
      throw new AppError("Meetup is full", 409);
    }

    const checkInCode =
      reg.checkInCode ?? (await uniqueMeetupCheckInCode(tx));

    const registration = await tx.meetupRegistration.update({
      where: { id: reg.id },
      data: {
        status: MeetupRegistrationStatus.CONFIRMED,
        amountPaid: money.total,
        paidAt: new Date(),
        checkInCode,
      },
      include: { meetup: true, payment: true },
    });

    await tx.payment.upsert({
      where: { meetupRegistrationId: reg.id },
      create: {
        meetupRegistrationId: reg.id,
        amount: money.total,
        currency: "INR",
        status: PaymentStatus.CAPTURED,
        method: opts.method,
        provider: opts.provider,
        providerRef: opts.providerRef,
        capturedAt: new Date(),
      },
      update: {
        amount: money.total,
        status: PaymentStatus.CAPTURED,
        method: opts.method,
        provider: opts.provider,
        providerRef: opts.providerRef,
        capturedAt: new Date(),
        refundedAt: null,
      },
    });

    return tx.meetupRegistration.findUniqueOrThrow({
      where: { id: reg.id },
      include: {
        meetup: {
          include: {
            group: { select: { id: true, name: true, slug: true } },
            venue: {
              select: { id: true, name: true, area: true, city: true },
            },
          },
        },
        payment: true,
      },
    });
  });

  return {
    registration: updated,
    pricing: money,
    checkInCode: updated.checkInCode,
    alreadyCaptured: false as const,
  };
}

export async function cancelMeetupRegistrationAsUser(opts: {
  registrationId: string;
  userId: string;
  reason?: string;
}) {
  const reg = await prisma.meetupRegistration.findUnique({
    where: { id: opts.registrationId },
    include: { meetup: true, payment: true },
  });
  if (!reg) throw new AppError("Registration not found", 404);
  if (reg.userId !== opts.userId) throw new AppError("Forbidden", 403);
  if (reg.status === MeetupRegistrationStatus.CANCELLED) {
    return reg;
  }
  if (reg.status === MeetupRegistrationStatus.ATTENDED) {
    throw new AppError("Cannot cancel after check-in");
  }
  if (reg.meetup.startsAt.getTime() - Date.now() < 3 * 60 * 60 * 1000) {
    throw new AppError("Too close to start to cancel", 409);
  }

  return prisma.meetupRegistration.update({
    where: { id: reg.id },
    data: {
      status: MeetupRegistrationStatus.CANCELLED,
      cancelledAt: new Date(),
      cancelReason: opts.reason ?? "Cancelled by guest",
    },
    include: { meetup: true, payment: true },
  });
}

export async function checkInMeetupByCode(input: {
  venueId: string;
  checkInCode: string;
}) {
  const code = input.checkInCode.trim().toUpperCase();
  const reg = await prisma.meetupRegistration.findUnique({
    where: { checkInCode: code },
    include: {
      meetup: { include: { venue: true, group: true } },
      user: {
        select: { id: true, firstName: true, fullName: true, phone: true },
      },
      payment: true,
    },
  });
  if (!reg) return null;
  if (reg.meetup.venueId !== input.venueId) {
    throw new AppError("Registration is not for this venue", 403);
  }
  if (reg.status === MeetupRegistrationStatus.CANCELLED) {
    throw new AppError("Registration was cancelled");
  }
  if (
    reg.status !== MeetupRegistrationStatus.CONFIRMED &&
    reg.status !== MeetupRegistrationStatus.ATTENDED &&
    reg.status !== MeetupRegistrationStatus.NO_SHOW
  ) {
    throw new AppError("Registration is not confirmed");
  }
  if (reg.status === MeetupRegistrationStatus.ATTENDED && reg.checkedInAt) {
    return { alreadyCheckedIn: true as const, kind: "meetup" as const, registration: reg };
  }

  const updated = await prisma.meetupRegistration.update({
    where: { id: reg.id },
    data: {
      status: MeetupRegistrationStatus.ATTENDED,
      checkedInAt: new Date(),
    },
    include: {
      meetup: { include: { venue: true, group: true } },
      user: {
        select: { id: true, firstName: true, fullName: true, phone: true },
      },
      payment: true,
    },
  });

  return {
    alreadyCheckedIn: false as const,
    kind: "meetup" as const,
    registration: updated,
  };
}

export { PENDING_PAYMENT_TTL_MS as MEETUP_PENDING_PAYMENT_TTL_MS };
