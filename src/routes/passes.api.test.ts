/**
 * Passes + cancellation policy over HTTP: the list a member sees, and the
 * refund each cancel actually fixes on the payment. Real PostgreSQL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuthProvider,
  BookingStatus,
  MeetupKind,
  MeetupRegistrationStatus,
  MeetupStatus,
  NytoTableType,
  PaymentProvider,
  PaymentStatus,
  PriceTier,
  TablePaymentType,
  TableStatus,
  VenueHostedBy,
  VerificationStatus,
} from "@prisma/client";
import { prisma } from "../lib/prisma";
import { issueSession } from "../lib/tokens";
import { api, withTestServer, type Json } from "../test/httpHarness";

const HOUR = 3_600_000;

async function dbReachable(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

describe("Passes API", () => {
  const stamp = Date.now();
  let reachable = false;
  let venueId = "";
  let groupId = "";
  let userId = "";
  let token = "";

  /** A paid, confirmed table seat starting [hours] from now. */
  async function paidTableBooking(hours: number, amount = 1199) {
    const table = await prisma.supperTable.create({
      data: {
        venueId,
        startsAt: new Date(Date.now() + hours * HOUR),
        bookingOpensAt: new Date(Date.now() - HOUR),
        priceTier: PriceTier.EVENING,
        seatPrice: amount,
        capacity: 6,
        tableType: NytoTableType.WEEKLY,
        paymentType: TablePaymentType.ALL_INCLUSIVE,
        status: TableStatus.OPEN,
        icebreakers: [],
      },
    });
    const booking = await prisma.booking.create({
      data: {
        userId,
        tableId: table.id,
        status: BookingStatus.CONFIRMED,
        amountPaid: amount,
        checkInCode: `PS${stamp % 100000}${Math.round(hours)}`,
        payment: {
          create: {
            amount,
            status: PaymentStatus.CAPTURED,
            provider: PaymentProvider.STUB,
            capturedAt: new Date(),
          },
        },
      },
    });
    await prisma.tableMember.create({ data: { tableId: table.id, userId } });
    return booking.id;
  }

  beforeAll(async () => {
    reachable = await dbReachable();
    if (!reachable) return;
    venueId = (
      await prisma.venue.create({
        data: { name: `Passes Venue ${stamp}`, address: "x", city: "Hyderabad", area: "Kondapur", hostedBy: VenueHostedBy.NYTO },
      })
    ).id;
    const user = await prisma.user.create({
      data: {
        email: `passes-${stamp}@nyto.test`,
        authProvider: AuthProvider.EMAIL,
        firstName: "Pia",
        verificationStatus: VerificationStatus.APPROVED,
      },
    });
    userId = user.id;
    token = (await issueSession(userId, { userAgent: "api-test" })).accessToken;
    groupId = (
      await prisma.meetupGroup.create({ data: { name: `Passes Group ${stamp}`, slug: `passes-${stamp}`, city: "Hyderabad" } })
    ).id;
  });

  afterAll(async () => {
    if (reachable && venueId) {
      await prisma.payment.deleteMany({
        where: { OR: [{ booking: { userId } }, { meetupRegistration: { userId } }] },
      });
      await prisma.booking.deleteMany({ where: { userId } });
      await prisma.meetupRegistration.deleteMany({ where: { userId } });
      await prisma.meetup.deleteMany({ where: { groupId } });
      await prisma.meetupGroup.deleteMany({ where: { id: groupId } });
      await prisma.supperTable.deleteMany({ where: { venueId } });
      await prisma.venue.delete({ where: { id: venueId } });
      await prisma.authSession.deleteMany({ where: { userId } });
      await prisma.user.delete({ where: { id: userId } });
    }
    await prisma.$disconnect();
  });

  it("lists an upcoming pass with the terms Manage will show", async () => {
    if (!reachable) return;
    await paidTableBooking(48);
    await withTestServer(async (base) => {
      const res = await api(base, "GET", "/passes", token);
      expect(res.status).toBe(200);
      const pass = (res.json.upcoming as Json[]).find((p) => p.title === `Passes Venue ${stamp}`)!;
      expect(pass).toMatchObject({ source: "table", status: "CONFIRMED", paid: 1199, seats: 1 });
      expect(pass.cancel).toMatchObject({ tier: "FULL", refundAmount: 1199 });
    });
  });

  it("refunds half between 3 and 24 hours, and moves the pass to Past", async () => {
    if (!reachable) return;
    const id = await paidTableBooking(10, 1000);
    await withTestServer(async (base) => {
      const res = await api(base, "POST", `/bookings/${id}/cancel`, token);
      expect(res.status).toBe(200);
      const payment = await prisma.payment.findUniqueOrThrow({ where: { bookingId: id } });
      expect(payment).toMatchObject({ status: PaymentStatus.REFUNDED, refundAmount: 500 });

      const list = await api(base, "GET", "/passes", token);
      const pass = (list.json.past as Json[]).find((p) => p.id === id)!;
      expect(pass).toMatchObject({ status: "CANCELLED", refund: { amount: 500, done: true }, cancel: null });
    });
  });

  it("refuses to cancel in the last 3 hours", async () => {
    if (!reachable) return;
    const id = await paidTableBooking(2);
    await withTestServer(async (base) => {
      const res = await api(base, "POST", `/bookings/${id}/cancel`, token);
      expect(res.status).toBe(409);
      const row = await prisma.booking.findUniqueOrThrow({ where: { id } });
      expect(row.status).toBe(BookingStatus.CONFIRMED);
    });
  });

  it("refunds a paid meetup spot in full more than a day out", async () => {
    if (!reachable) return;
    const meetup = await prisma.meetup.create({
      data: {
        groupId,
        kind: MeetupKind.PAID,
        status: MeetupStatus.PUBLISHED,
        title: `Paid Jam ${stamp}`,
        startsAt: new Date(Date.now() + 72 * HOUR),
        publicLocation: "Jubilee Hills",
        ticketAmount: 450,
      },
    });
    const reg = await prisma.meetupRegistration.create({
      data: {
        meetupId: meetup.id,
        userId,
        status: MeetupRegistrationStatus.CONFIRMED,
        amountPaid: 450,
        payment: {
          create: { amount: 450, status: PaymentStatus.CAPTURED, provider: PaymentProvider.STUB, capturedAt: new Date() },
        },
      },
    });
    await withTestServer(async (base) => {
      const res = await api(base, "POST", `/meetups/registrations/${reg.id}/cancel`, token);
      expect(res.status).toBe(200);
      const payment = await prisma.payment.findUniqueOrThrow({ where: { meetupRegistrationId: reg.id } });
      expect(payment).toMatchObject({ status: PaymentStatus.REFUNDED, refundAmount: 450 });
    });
  });

  it("returns profile stats with reliability hidden for new members", async () => {
    if (!reachable) return;
    await withTestServer(async (base) => {
      const res = await api(base, "GET", "/passes/stats", token);
      expect(res.json.stats).toMatchObject({ outingsAttended: 0, reliabilityPct: null, reliabilityNeeds: 3 });
    });
  });
});
