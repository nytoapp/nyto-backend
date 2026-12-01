/**
 * Meetups domain tests — pure + PostgreSQL integration.
 * Skips DB cases cleanly when DATABASE_URL is unreachable.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuthProvider,
  MeetupKind,
  MeetupRegistrationStatus,
  MeetupStatus,
  PaymentMethod,
  PaymentProvider,
  UserRole,
  VenueHostedBy,
  VerificationStatus,
} from "@prisma/client";
import { AppError } from "../middleware/errorHandler";
import { prisma } from "./prisma";
import {
  captureMeetupPayment,
  cancelMeetupRegistrationAsUser,
  checkInMeetupByCode,
  meetupMoney,
  registerForMeetup,
  seatsHoldingMeetup,
  serializeMeetupForUser,
} from "./meetupLifecycle";

async function dbReachable(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

describe("meetupMoney", () => {
  it("returns zeros for free tickets", () => {
    expect(meetupMoney(0)).toEqual({ seatSubtotal: 0, gst: 0, total: 0 });
    expect(meetupMoney(-1)).toEqual({ seatSubtotal: 0, gst: 0, total: 0 });
  });

  it("applies 5% GST like table pricing", () => {
    expect(meetupMoney(799, 1)).toEqual({
      seatSubtotal: 799,
      gst: 40,
      total: 839,
    });
  });
});

describe("seatsHoldingMeetup", () => {
  it("counts pending, confirmed, and attended seats", () => {
    expect(
      seatsHoldingMeetup([
        { status: MeetupRegistrationStatus.PENDING_PAYMENT, seats: 1 },
        { status: MeetupRegistrationStatus.CONFIRMED, seats: 2 },
        { status: MeetupRegistrationStatus.ATTENDED, seats: 1 },
        { status: MeetupRegistrationStatus.CANCELLED, seats: 9 },
      ]),
    ).toBe(4);
  });
});

describe("meetupLifecycle (integration)", () => {
  const ids = {
    groupId: "",
    freeMeetupId: "",
    paidMeetupId: "",
    venueId: "",
    verifiedUserId: "",
    unverifiedUserId: "",
    fillerUserIds: [] as string[],
  };

  beforeAll(async () => {
    if (!(await dbReachable())) return;

    const stamp = Date.now();
    const venue = await prisma.venue.create({
      data: {
        name: `Meetup Test Venue ${stamp}`,
        address: "Test Rd",
        city: "Hyderabad",
        area: "Ameerpet",
        hostedBy: VenueHostedBy.PARTNER,
      },
    });
    ids.venueId = venue.id;

    const group = await prisma.meetupGroup.create({
      data: {
        name: `Meetup Test Group ${stamp}`,
        slug: `meetup-test-${stamp}`,
        description: "lifecycle fixture",
        city: "Hyderabad",
      },
    });
    ids.groupId = group.id;

    const startsAt = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
    const free = await prisma.meetup.create({
      data: {
        groupId: group.id,
        kind: MeetupKind.FREE,
        status: MeetupStatus.PUBLISHED,
        title: `Free lifecycle ${stamp}`,
        capacity: 2,
        publicLocation: "Public park",
        exactLocation: "Gate B · north fountain",
        startsAt,
        ticketAmount: 0,
      },
    });
    ids.freeMeetupId = free.id;

    const paid = await prisma.meetup.create({
      data: {
        groupId: group.id,
        kind: MeetupKind.PAID,
        status: MeetupStatus.PUBLISHED,
        title: `Paid lifecycle ${stamp}`,
        capacity: 3,
        publicLocation: "Ameerpet",
        exactLocation: "Kitchen door code NYTO",
        venueId: venue.id,
        startsAt,
        ticketAmount: 500,
      },
    });
    ids.paidMeetupId = paid.id;

    const verified = await prisma.user.create({
      data: {
        email: `meetup-verified-${stamp}@nyto.test`,
        authProvider: AuthProvider.EMAIL,
        role: UserRole.USER,
        fullName: "Verified Guest",
        verificationStatus: VerificationStatus.APPROVED,
      },
    });
    ids.verifiedUserId = verified.id;

    const unverified = await prisma.user.create({
      data: {
        email: `meetup-unverified-${stamp}@nyto.test`,
        authProvider: AuthProvider.EMAIL,
        role: UserRole.USER,
        fullName: "Unverified Guest",
        verificationStatus: VerificationStatus.PENDING,
      },
    });
    ids.unverifiedUserId = unverified.id;
  });

  afterAll(async () => {
    if (!ids.groupId) {
      await prisma.$disconnect();
      return;
    }
    const userIds = [
      ids.verifiedUserId,
      ids.unverifiedUserId,
      ...ids.fillerUserIds,
    ].filter(Boolean);

    await prisma.meetupMessage.deleteMany({
      where: { meetupId: { in: [ids.freeMeetupId, ids.paidMeetupId] } },
    });
    await prisma.payment.deleteMany({
      where: {
        meetupRegistration: {
          meetupId: { in: [ids.freeMeetupId, ids.paidMeetupId] },
        },
      },
    });
    await prisma.meetupRegistration.deleteMany({
      where: { meetupId: { in: [ids.freeMeetupId, ids.paidMeetupId] } },
    });
    await prisma.meetup.deleteMany({
      where: { id: { in: [ids.freeMeetupId, ids.paidMeetupId] } },
    });
    await prisma.meetupGroup.deleteMany({ where: { id: ids.groupId } });
    if (ids.venueId) {
      await prisma.venue.deleteMany({ where: { id: ids.venueId } });
    }
    if (userIds.length) {
      await prisma.authSession.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await prisma.$disconnect();
  });

  it("blocks RSVP without APPROVED verification", async () => {
    if (!ids.freeMeetupId) return;
    await expect(
      registerForMeetup({
        meetupId: ids.freeMeetupId,
        userId: ids.unverifiedUserId,
        verificationApproved: false,
      }),
    ).rejects.toMatchObject({ statusCode: 403 } satisfies Partial<AppError>);
  });

  it("free RSVP confirms immediately, issues code, reveals exact location", async () => {
    if (!ids.freeMeetupId) return;

    const { registration } = await registerForMeetup({
      meetupId: ids.freeMeetupId,
      userId: ids.verifiedUserId,
      verificationApproved: true,
    });

    expect(registration.status).toBe(MeetupRegistrationStatus.CONFIRMED);
    expect(registration.checkInCode).toBeTruthy();
    expect(registration.amountPaid).toBe(0);

    const hidden = await serializeMeetupForUser(ids.freeMeetupId);
    expect(hidden.exactLocation).toBeNull();

    const revealed = await serializeMeetupForUser(
      ids.freeMeetupId,
      ids.verifiedUserId,
    );
    expect(revealed.exactLocation).toBe("Gate B · north fountain");
    expect(revealed.myRegistration).toBeTruthy();
  });

  it("enforces capacity on free meetup", async () => {
    if (!ids.freeMeetupId) return;

    const filler = await prisma.user.create({
      data: {
        email: `meetup-filler-${Date.now()}@nyto.test`,
        authProvider: AuthProvider.EMAIL,
        role: UserRole.USER,
        fullName: "Filler",
        verificationStatus: VerificationStatus.APPROVED,
      },
    });
    ids.fillerUserIds.push(filler.id);

    // capacity=2; verified already holds 1
    await registerForMeetup({
      meetupId: ids.freeMeetupId,
      userId: filler.id,
      verificationApproved: true,
    });

    const overflow = await prisma.user.create({
      data: {
        email: `meetup-overflow-${Date.now()}@nyto.test`,
        authProvider: AuthProvider.EMAIL,
        role: UserRole.USER,
        fullName: "Overflow",
        verificationStatus: VerificationStatus.APPROVED,
      },
    });
    ids.fillerUserIds.push(overflow.id);

    await expect(
      registerForMeetup({
        meetupId: ids.freeMeetupId,
        userId: overflow.id,
        verificationApproved: true,
      }),
    ).rejects.toMatchObject({ statusCode: 409 } satisfies Partial<AppError>);
  });

  it("paid registration stays pending until capture, then check-in works", async () => {
    if (!ids.paidMeetupId) return;

    const { registration } = await registerForMeetup({
      meetupId: ids.paidMeetupId,
      userId: ids.verifiedUserId,
      verificationApproved: true,
    });
    expect(registration.status).toBe(MeetupRegistrationStatus.PENDING_PAYMENT);
    expect(registration.checkInCode).toBeNull();

    const captured = await captureMeetupPayment({
      registrationId: registration.id,
      userId: ids.verifiedUserId,
      provider: PaymentProvider.STUB,
      providerRef: `nyto_meetup_test_${Date.now()}`,
      method: PaymentMethod.UPI,
    });

    expect(captured.registration.status).toBe(
      MeetupRegistrationStatus.CONFIRMED,
    );
    expect(captured.checkInCode).toBeTruthy();
    expect(captured.pricing.total).toBe(525); // 500 + 5% GST

    const door = await checkInMeetupByCode({
      venueId: ids.venueId,
      checkInCode: captured.checkInCode!,
    });
    expect(door?.alreadyCheckedIn).toBe(false);
    expect(door?.kind).toBe("meetup");

    const again = await checkInMeetupByCode({
      venueId: ids.venueId,
      checkInCode: captured.checkInCode!,
    });
    expect(again?.alreadyCheckedIn).toBe(true);
  });

  it("rejects cancel inside 3h window after moving start forward", async () => {
    if (!ids.paidMeetupId) return;

    // Fresh guest + registration far enough out, then pull startsAt forward.
    const guest = await prisma.user.create({
      data: {
        email: `meetup-cancel-${Date.now()}@nyto.test`,
        authProvider: AuthProvider.EMAIL,
        role: UserRole.USER,
        fullName: "Cancel Guest",
        verificationStatus: VerificationStatus.APPROVED,
      },
    });
    ids.fillerUserIds.push(guest.id);

    const { registration } = await registerForMeetup({
      meetupId: ids.paidMeetupId,
      userId: guest.id,
      verificationApproved: true,
    });
    await captureMeetupPayment({
      registrationId: registration.id,
      userId: guest.id,
      provider: PaymentProvider.STUB,
      providerRef: `nyto_meetup_cancel_${Date.now()}`,
      method: PaymentMethod.UPI,
    });

    await prisma.meetup.update({
      where: { id: ids.paidMeetupId },
      data: { startsAt: new Date(Date.now() + 60 * 60 * 1000) },
    });

    await expect(
      cancelMeetupRegistrationAsUser({
        registrationId: registration.id,
        userId: guest.id,
      }),
    ).rejects.toMatchObject({ statusCode: 409 } satisfies Partial<AppError>);
  });
});
