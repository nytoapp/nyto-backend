/**
 * Group booking HTTP contract: squad sizes, group offers, private seat locks
 * and the price snapshot. Ephemeral Express server against real PostgreSQL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuthProvider,
  BookingStatus,
  NytoTableType,
  PriceTier,
  TablePaymentType,
  TableStatus,
  VenueHostedBy,
  VerificationStatus,
} from "@prisma/client";
import { prisma } from "../lib/prisma";
import { quote } from "../lib/pricing";
import { issueSession } from "../lib/tokens";
import { api, withTestServer, type Json } from "../test/httpHarness";

const SEAT_PRICE = 1000;

async function dbReachable(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

describe("Group booking API", () => {
  const stamp = Date.now();
  let reachable = false;
  let venueId = "";
  const userIds: string[] = [];
  const tokens: string[] = [];

  async function newTable(): Promise<string> {
    const startsAt = new Date(Date.now() + 3 * 86_400_000);
    const table = await prisma.supperTable.create({
      data: {
        venueId,
        startsAt,
        bookingOpensAt: new Date(Date.now() - 60_000),
        priceTier: PriceTier.EVENING,
        seatPrice: SEAT_PRICE,
        capacity: 6,
        minGuests: 4,
        tableType: NytoTableType.WEEKLY,
        paymentType: TablePaymentType.ALL_INCLUSIVE,
        status: TableStatus.OPEN,
        icebreakers: ["Test"],
      },
    });
    return table.id;
  }

  beforeAll(async () => {
    reachable = await dbReachable();
    if (!reachable) return;
    const venue = await prisma.venue.create({
      data: {
        name: `Group Booking Venue ${stamp}`,
        address: "Test St",
        city: "Hyderabad",
        area: "Jubilee Hills",
        hostedBy: VenueHostedBy.NYTO,
      },
    });
    venueId = venue.id;
    for (const n of [1, 2]) {
      const user = await prisma.user.create({
        data: {
          email: `group-${n}-${stamp}@nyto.test`,
          authProvider: AuthProvider.EMAIL,
          fullName: `Group Guest ${n}`,
          verificationStatus: VerificationStatus.APPROVED,
        },
      });
      userIds.push(user.id);
      tokens.push((await issueSession(user.id, { userAgent: "api-test" })).accessToken);
    }
  });

  afterAll(async () => {
    if (reachable && venueId) {
      await prisma.booking.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.supperTable.deleteMany({ where: { venueId } });
      await prisma.venue.delete({ where: { id: venueId } });
      await prisma.authSession.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await prisma.$disconnect();
  });

  it("holds a squad of 4 at the 10% offer and snapshots the price", async () => {
    if (!reachable) return;
    const tableId = await newTable();
    await withTestServer(async (base) => {
      const res = await api(base, "POST", "/bookings", tokens[0], {
        tableId,
        bookingType: "GROUP",
        seatsBooked: 4,
      });
      expect(res.status).toBe(201);
      const expected = quote({ unitPrice: SEAT_PRICE, seats: 4 });
      expect(res.json.pricing).toMatchObject({ discountPct: 10, total: expected.total });

      const booking = res.json.booking as Json;
      const row = await prisma.booking.findUniqueOrThrow({ where: { id: String(booking.id) } });
      expect(row).toMatchObject({ seatsBooked: 4, lockedSeats: 0, totalAmount: expected.total });
    });
  });

  it("locks the rest of an empty table, and a stranger can no longer join", async () => {
    if (!reachable) return;
    const tableId = await newTable();
    await withTestServer(async (base) => {
      const res = await api(base, "POST", "/bookings", tokens[0], {
        tableId,
        bookingType: "GROUP",
        seatsBooked: 4,
        lockRemaining: true,
      });
      expect(res.status).toBe(201);
      expect(res.json.pricing).toMatchObject({ holdFee: 200 });
      const row = await prisma.booking.findFirstOrThrow({
        where: { tableId, userId: userIds[0], status: BookingStatus.PENDING_PAYMENT },
      });
      expect(row.lockedSeats).toBe(2);

      const stranger = await api(base, "POST", "/bookings", tokens[1], {
        tableId,
        bookingType: "SOLO",
        seatsBooked: 1,
      });
      expect(stranger.status).toBeGreaterThanOrEqual(400);
    });
  });

  it("refuses a lock once someone else has joined", async () => {
    if (!reachable) return;
    const tableId = await newTable();
    await withTestServer(async (base) => {
      const first = await api(base, "POST", "/bookings", tokens[1], {
        tableId,
        bookingType: "SOLO",
        seatsBooked: 1,
      });
      expect(first.status).toBe(201);
      const res = await api(base, "POST", "/bookings", tokens[0], {
        tableId,
        bookingType: "GROUP",
        seatsBooked: 3,
        lockRemaining: true,
      });
      expect(res.status).toBe(400);
      expect(String(res.json.error ?? res.json.message)).toMatch(/already joined/);
    });
  });

  it("rejects a squad bigger than the table", async () => {
    if (!reachable) return;
    const tableId = await newTable();
    await withTestServer(async (base) => {
      const res = await api(base, "POST", "/bookings", tokens[0], {
        tableId,
        bookingType: "GROUP",
        seatsBooked: 7,
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });
});
