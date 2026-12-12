/**
 * Account deletion on real PostgreSQL: personal data goes, the money ledger
 * stays, and a member with something live can't vanish from under others.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuthProvider,
  MeetupKind,
  MeetupRegistrationStatus,
  MeetupStatus,
  PaymentProvider,
  PaymentStatus,
  VerificationStatus,
} from "@prisma/client";
import { prisma } from "../prisma";
import { publicUserBrief } from "../tableChat";
import { DELETED_MEMBER_NAME, deleteAccount } from "./deleteAccount";

const HOUR = 3_600_000;

async function dbReachable(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

describe("deleteAccount", () => {
  const stamp = Date.now();
  let reachable = false;
  let groupId = "";
  const users: string[] = [];
  const meetups: string[] = [];

  async function makeUser(phone: string) {
    const u = await prisma.user.create({
      data: {
        phone,
        email: `del-${phone}@nyto.test`,
        authProvider: AuthProvider.PHONE,
        firstName: "Asha",
        fullName: "Asha Verma",
        gender: "woman",
        interests: ["fine_dining"],
        verificationStatus: VerificationStatus.APPROVED,
      },
    });
    users.push(u.id);
    return u.id;
  }

  async function registrationFor(userId: string, startsInHours: number) {
    const m = await prisma.meetup.create({
      data: {
        groupId,
        kind: MeetupKind.PAID,
        status: MeetupStatus.PUBLISHED,
        title: "Deletion test",
        startsAt: new Date(Date.now() + startsInHours * HOUR),
        publicLocation: "Banjara Hills",
        capacity: 6,
        minGuests: 1,
        ticketAmount: 400,
      },
    });
    meetups.push(m.id);
    const reg = await prisma.meetupRegistration.create({
      data: {
        meetupId: m.id,
        userId,
        status: startsInHours > 0 ? MeetupRegistrationStatus.CONFIRMED : MeetupRegistrationStatus.ATTENDED,
        seats: 1,
        amountPaid: 400,
      },
    });
    await prisma.payment.create({
      data: {
        meetupRegistrationId: reg.id,
        amount: 400,
        status: PaymentStatus.CAPTURED,
        provider: PaymentProvider.RAZORPAY,
        providerRef: `pay_del_${reg.id}`,
      },
    });
    return reg.id;
  }

  beforeAll(async () => {
    reachable = await dbReachable();
    if (!reachable) return;
    groupId = (
      await prisma.meetupGroup.create({
        data: { name: `Delete club ${stamp}`, slug: `delete-${stamp}`, city: "Hyderabad" },
      })
    ).id;
  });

  afterAll(async () => {
    if (reachable) {
      const regs = await prisma.meetupRegistration.findMany({ where: { meetupId: { in: meetups } }, select: { id: true } });
      await prisma.payment.deleteMany({ where: { meetupRegistrationId: { in: regs.map((r) => r.id) } } });
      await prisma.meetupRegistration.deleteMany({ where: { meetupId: { in: meetups } } });
      await prisma.meetup.deleteMany({ where: { id: { in: meetups } } });
      await prisma.meetupGroup.deleteMany({ where: { id: groupId } });
      await prisma.user.deleteMany({ where: { id: { in: users } } });
    }
    await prisma.$disconnect();
  });

  it("wipes personal data but keeps past bookings and payments", async ({ skip }) => {
    if (!reachable) skip();
    const phone = `+9170${String(stamp).slice(-8)}`;
    const userId = await makeUser(phone);
    const regId = await registrationFor(userId, -48);

    await deleteAccount(userId);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.deletedAt).not.toBeNull();
    expect(user.phone).toBeNull();
    expect(user.email).toBeNull();
    expect(user.firstName).toBeNull();
    expect(user.fullName).toBe(DELETED_MEMBER_NAME);
    expect(user.gender).toBeNull();
    expect(user.interests).toEqual([]);

    const reg = await prisma.meetupRegistration.findUniqueOrThrow({ where: { id: regId }, include: { payment: true } });
    expect(reg.status).toBe(MeetupRegistrationStatus.ATTENDED);
    expect(reg.payment?.amount).toBe(400);

    // The number is free to sign up again as a new member.
    const again = await makeUser(phone);
    expect(again).not.toBe(userId);
  });

  it("refuses while the member has an upcoming pass", async ({ skip }) => {
    if (!reachable) skip();
    const userId = await makeUser(`+9171${String(stamp).slice(-8)}`);
    await registrationFor(userId, 72);
    await expect(deleteAccount(userId)).rejects.toMatchObject({ statusCode: 409 });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.deletedAt).toBeNull();
  });

  it("can't delete the same account twice", async ({ skip }) => {
    if (!reachable) skip();
    const userId = await makeUser(`+9172${String(stamp).slice(-8)}`);
    await deleteAccount(userId);
    await expect(deleteAccount(userId)).rejects.toMatchObject({ statusCode: 404 });
  });

  it("a payment record can't be deleted with its registration", async ({ skip }) => {
    if (!reachable) skip();
    const userId = await makeUser(`+9173${String(stamp).slice(-8)}`);
    const regId = await registrationFor(userId, -24);
    await expect(prisma.meetupRegistration.delete({ where: { id: regId } })).rejects.toThrow();
  });
});

describe("publicUserBrief", () => {
  it("never shows a surname", () => {
    expect(publicUserBrief({ id: "u", firstName: null, fullName: "Asha Verma" }).firstName).toBe("Asha");
    expect(publicUserBrief({ id: "u", firstName: " Rohan ", fullName: "Rohan Rao" }).firstName).toBe("Rohan");
    expect(publicUserBrief({ id: "u", firstName: null, fullName: "" }).firstName).toBe("Guest");
  });
});
