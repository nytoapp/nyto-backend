/**
 * Chats HTTP contract: the unified group list, roster privacy, unread counts,
 * and the consent-first "Say hi" rules. Ephemeral server, real PostgreSQL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuthProvider,
  BookingStatus,
  BookingType,
  NytoTableType,
  PriceTier,
  TablePaymentType,
  TableStatus,
  VenueHostedBy,
  VerificationStatus,
} from "@prisma/client";
import { prisma } from "../lib/prisma";
import { issueSession } from "../lib/tokens";
import { api, withTestServer, type Json } from "../test/httpHarness";

async function dbReachable(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

describe("Chats API", () => {
  const stamp = Date.now();
  let reachable = false;
  let venueId = "";
  let tableId = "";
  /** [0] Asha, [1] Ben, [2] Chitra on the table; [3] Dev is not. */
  const users: string[] = [];
  const tokens: string[] = [];

  beforeAll(async () => {
    reachable = await dbReachable();
    if (!reachable) return;
    const venue = await prisma.venue.create({
      data: {
        name: `Chats Venue ${stamp}`,
        address: "Test St",
        city: "Hyderabad",
        area: "Banjara Hills",
        hostedBy: VenueHostedBy.NYTO,
      },
    });
    venueId = venue.id;
    const table = await prisma.supperTable.create({
      data: {
        venueId,
        startsAt: new Date(Date.now() + 2 * 86_400_000),
        bookingOpensAt: new Date(Date.now() - 60_000),
        priceTier: PriceTier.EVENING,
        seatPrice: 900,
        capacity: 6,
        tableType: NytoTableType.WEEKLY,
        paymentType: TablePaymentType.ALL_INCLUSIVE,
        status: TableStatus.OPEN,
        icebreakers: ["Best biryani in town?"],
      },
    });
    tableId = table.id;

    const people = [
      { name: "Asha", energy: "extroverted", interests: ["Live music", "Padel"] },
      { name: "Ben", energy: "introverted", interests: ["live music"] },
      { name: "Chitra", energy: null, interests: [] },
      { name: "Dev", energy: null, interests: [] },
    ];
    for (const [i, p] of people.entries()) {
      const user = await prisma.user.create({
        data: {
          email: `chats-${i}-${stamp}@nyto.test`,
          authProvider: AuthProvider.EMAIL,
          firstName: p.name,
          fullName: `${p.name} Surname`,
          dateOfBirth: new Date("1997-03-01T00:00:00Z"),
          socialEnergy: p.energy,
          interests: p.interests,
          tableOneLiner: `${p.name} brings snacks`,
          verificationStatus: VerificationStatus.APPROVED,
        },
      });
      users.push(user.id);
      tokens.push((await issueSession(user.id, { userAgent: "api-test" })).accessToken);
      if (i < 3) {
        await prisma.booking.create({
          data: {
            userId: user.id,
            tableId,
            bookingType: i === 0 ? BookingType.GROUP : BookingType.SOLO,
            seatsBooked: i === 0 ? 2 : 1,
            status: BookingStatus.CONFIRMED,
            checkInCode: `CH${stamp % 1_000_000}${i}`,
          },
        });
        await prisma.tableMember.create({ data: { tableId, userId: user.id } });
      }
    }
  });

  afterAll(async () => {
    if (reachable && venueId) {
      await prisma.directThread.deleteMany({
        where: { OR: [{ userLowId: { in: users } }, { userHighId: { in: users } }] },
      });
      await prisma.chatReadCursor.deleteMany({ where: { userId: { in: users } } });
      await prisma.booking.deleteMany({ where: { userId: { in: users } } });
      await prisma.supperTable.deleteMany({ where: { venueId } });
      await prisma.venue.delete({ where: { id: venueId } });
      await prisma.authSession.deleteMany({ where: { userId: { in: users } } });
      await prisma.user.deleteMany({ where: { id: { in: users } } });
    }
    await prisma.$disconnect();
  });

  it("lists the table among my groups, with unread counts from others", async () => {
    if (!reachable) return;
    await withTestServer(async (base) => {
      const post = await api(base, "POST", `/chats/groups/table/${tableId}/messages`, tokens[1], {
        body: "Hi all!",
        clientMessageId: `cm-${stamp}-1`,
      });
      expect(post.status).toBe(201);
      // A retry with the same client id is not a second message.
      const retry = await api(base, "POST", `/chats/groups/table/${tableId}/messages`, tokens[1], {
        body: "Hi all!",
        clientMessageId: `cm-${stamp}-1`,
      });
      expect(retry.status).toBe(200);
      expect(retry.json.duplicate).toBe(true);

      const list = await api(base, "GET", "/chats/groups", tokens[0]);
      const row = (list.json.groups as Json[]).find((g) => g.id === tableId)!;
      expect(row).toMatchObject({ kind: "TABLE", unreadCount: 1, memberCount: 3 });
      expect(row.lastMessage).toMatchObject({ body: "Hi all!", senderName: "Ben", mine: false });

      await api(base, "POST", `/chats/groups/table/${tableId}/read`, tokens[0]);
      const after = await api(base, "GET", "/chats/groups", tokens[0]);
      const again = (after.json.groups as Json[]).find((g) => g.id === tableId)!;
      expect(again.unreadCount).toBe(0);
    });
  });

  it("shows the roster without surnames, birth dates or exact ages", async () => {
    if (!reachable) return;
    await withTestServer(async (base) => {
      const res = await api(base, "GET", `/chats/groups/table/${tableId}`, tokens[0]);
      expect(res.status).toBe(200);
      const group = res.json.group as Json;
      const roster = group.roster as Json[];
      expect(roster.map((m) => m.firstName)).toEqual(["Asha", "Ben", "Chitra"]);
      expect(roster[0]).toMatchObject({ isYou: true, guests: 1 });
      expect(roster[1]).toMatchObject({ energy: "Introvert", verified: true, hi: "none" });
      expect(roster[1]!.ageRange).toMatch(/20s/);
      expect(JSON.stringify(roster)).not.toMatch(/Surname|1997|dateOfBirth|email/);
      expect(group.pass).toMatchObject({ seats: 2, checkedIn: false });
      expect(group.openSpots).toBe(2); // 6 seats − Asha's 2 − Ben − Chitra
      expect(group.icebreaker).toBe("Best biryani in town?");
      expect(group.match).toMatchObject({ line: "2 of you are into Live music" });
    });
  });

  it("keeps strangers out of the chat", async () => {
    if (!reachable) return;
    await withTestServer(async (base) => {
      const res = await api(base, "GET", `/chats/groups/table/${tableId}`, tokens[3]);
      expect(res.status).toBe(403);
      const send = await api(base, "POST", `/chats/groups/table/${tableId}/messages`, tokens[3], {
        body: "let me in",
      });
      expect(send.status).toBe(403);
    });
  });

  it("says hi before the event, holds replies until accepted, and goes mutual", async () => {
    if (!reachable) return;
    await withTestServer(async (base) => {
      const origin = { kind: "TABLE", id: tableId };
      const hi = await api(base, "POST", "/chat/direct/open", tokens[0], {
        userId: users[1],
        note: "Hey Ben, also into live music?",
        origin,
      });
      expect(hi.status).toBe(201);
      expect(hi.json.hi).toBe("sent");
      const threadId = String((hi.json.conversation as Json).threadId);

      // One hello only: nothing more until Ben accepts.
      const extra = await api(base, "POST", `/chat/direct/${threadId}/messages`, tokens[0], {
        body: "hello??",
      });
      expect(extra.status).toBe(403);

      // Ben sees it in Requests, with the plan it came from.
      const requests = await api(base, "GET", "/chat/direct?inbox=requests", tokens[1]);
      const card = (requests.json.conversations as Json[]).find((c) => c.threadId === threadId)!;
      expect(card.lastMessage).toMatchObject({ body: "Hey Ben, also into live music?" });
      expect(card.origin).toMatchObject({ kind: "TABLE", title: `Chats Venue ${stamp}` });

      // Ben says hi back from the roster: the chat opens for both.
      const back = await api(base, "POST", "/chat/direct/open", tokens[1], {
        userId: users[0],
        origin,
      });
      expect(back.json.hi).toBe("connected");
      const reply = await api(base, "POST", `/chat/direct/${threadId}/messages`, tokens[0], {
        body: "Great, see you Friday",
      });
      expect(reply.status).toBe(201);
    });
  });

  it("makes ignoring silent: the sender still sees 'sent' and cannot retry", async () => {
    if (!reachable) return;
    await withTestServer(async (base) => {
      const hi = await api(base, "POST", "/chat/direct/open", tokens[2], {
        userId: users[1],
        origin: { kind: "TABLE", id: tableId },
      });
      const threadId = String((hi.json.conversation as Json).threadId);
      const ignore = await api(base, "POST", `/chat/direct/${threadId}/decline`, tokens[1]);
      expect(ignore.status).toBe(200);

      const again = await api(base, "POST", "/chat/direct/open", tokens[2], {
        userId: users[1],
        origin: { kind: "TABLE", id: tableId },
      });
      expect(again.status).toBe(200);
      expect(again.json.hi).toBe("sent");
      expect((again.json.conversation as Json).status).toBe("PENDING");

      const roster = await api(base, "GET", `/chats/groups/table/${tableId}`, tokens[2]);
      const ben = ((roster.json.group as Json).roster as Json[]).find((m) => m.id === users[1])!;
      expect(ben.hi).toBe("sent");
      const messages = await prisma.directMessage.count({ where: { threadId } });
      expect(messages).toBe(1);
    });
  });

  it("refuses a hello to someone not on the same plan", async () => {
    if (!reachable) return;
    await withTestServer(async (base) => {
      const res = await api(base, "POST", "/chat/direct/open", tokens[0], {
        userId: users[3],
        origin: { kind: "TABLE", id: tableId },
      });
      expect(res.status).toBe(403);
    });
  });
});
