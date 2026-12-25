/**
 * Host a plan + clubs over HTTP, on real PostgreSQL: tier caps, the plan
 * appearing on Explore, the host not booking their own plan, club pages and
 * following.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthProvider, HostApplicationStatus, VerificationStatus } from "@prisma/client";
import { membersGroupSlug } from "../lib/hosting/hostPlan";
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

describe("Host & clubs API", () => {
  const stamp = Date.now();
  let reachable = false;
  const users: string[] = [];
  let memberToken = "";
  let organizerToken = "";
  let clubId = "";

  async function makeUser(name: string) {
    const u = await prisma.user.create({
      data: {
        email: `host-${name}-${stamp}@nyto.test`,
        authProvider: AuthProvider.EMAIL,
        firstName: name,
        verificationStatus: VerificationStatus.APPROVED,
      },
    });
    users.push(u.id);
    return { id: u.id, token: (await issueSession(u.id, { userAgent: "api-test" })).accessToken };
  }

  const body = (over: Json = {}) => ({
    title: "Sunday padel doubles",
    category: "sports",
    mode: "SEATS",
    area: "Kondapur",
    venueName: "Smash Court",
    startsAt: new Date(Date.now() + 48 * HOUR).toISOString(),
    spots: 4,
    price: 300,
    ...over,
  });

  beforeAll(async () => {
    reachable = await dbReachable();
    if (!reachable) return;
    const member = await makeUser("Meera");
    memberToken = member.token;
    const organizer = await makeUser("Omar");
    organizerToken = organizer.token;
    clubId = (
      await prisma.meetupGroup.create({
        data: {
          name: `Omar Run Club ${stamp}`,
          slug: `omar-run-${stamp}`,
          city: "Hyderabad",
          ownerUserId: organizer.id,
          verified: true,
          tagline: "Easy 5k loops",
        },
      })
    ).id;
    await prisma.hostApplication.create({
      data: {
        userId: organizer.id,
        status: HostApplicationStatus.APPROVED,
        contactName: "Omar",
        venueName: "Omar Run Club",
        address: "x",
      },
    });
  });

  afterAll(async () => {
    if (reachable) {
      await prisma.meetupRegistration.deleteMany({ where: { userId: { in: users } } });
      await prisma.meetup.deleteMany({ where: { hostUserId: { in: users } } });
      await prisma.meetupGroupMember.deleteMany({ where: { userId: { in: users } } });
      await prisma.meetupGroup.deleteMany({ where: { id: clubId } });
      await prisma.hostApplication.deleteMany({ where: { userId: { in: users } } });
      await prisma.authSession.deleteMany({ where: { userId: { in: users } } });
      await prisma.user.deleteMany({ where: { id: { in: users } } });
    }
    await prisma.$disconnect();
  });

  it("tells a member their tier and limits", async () => {
    if (!reachable) return;
    await withTestServer(async (base) => {
      const res = await api(base, "GET", "/host/profile", memberToken);
      expect(res.status).toBe(200);
      expect(res.json.tier).toBe("member");
      expect((res.json.limits as Json).maxSpots).toBe(8);
    });
  });

  it("publishes a member plan to Explore and stops the host booking it", async () => {
    if (!reachable) return;
    await withTestServer(async (base) => {
      const res = await api(base, "POST", "/host/plans", memberToken, body());
      expect(res.status).toBe(201);
      const id = (res.json.plan as Json).id as string;

      const feed = await api(base, "GET", "/explore", null);
      const all = JSON.stringify(feed.json);
      expect(all).toContain(id);
      const meetup = await prisma.meetup.findUniqueOrThrow({ where: { id }, include: { group: true } });
      expect(meetup.group.slug).toBe(membersGroupSlug("Hyderabad"));
      expect(meetup.hostType).toBe("MEMBER");
      expect(meetup.minGuests).toBe(2);

      const own = await api(base, "POST", `/meetups/${id}/registrations`, memberToken, { seats: 1 });
      expect(own.status).toBe(409);

      const guest = await makeUser("Gita");
      const joined = await api(base, "POST", `/meetups/${id}/registrations`, guest.token, { seats: 1 });
      expect(joined.status).toBeLessThan(300);

      const cancel = await api(base, "DELETE", `/host/plans/${id}`, memberToken);
      expect(cancel.status).toBe(200);
      const reg = await prisma.meetupRegistration.findFirstOrThrow({ where: { meetupId: id, userId: guest.id } });
      expect(reg.status).toBe("CANCELLED");
      expect(reg.cancelReason).toBe("Host cancelled the plan");
    });
  });

  it("refuses a member plan over 8 spots and a paid Find Company plan", async () => {
    if (!reachable) return;
    await withTestServer(async (base) => {
      expect((await api(base, "POST", "/host/plans", memberToken, body({ spots: 12 }))).status).toBe(422);
      expect(
        (await api(base, "POST", "/host/plans", memberToken, body({ mode: "FIND_COMPANY", price: 100 }))).status,
      ).toBe(422);
    });
  });

  it("lets an organizer post a big plan with a poster into their club", async () => {
    if (!reachable) return;
    await withTestServer(async (base) => {
      const res = await api(
        base,
        "POST",
        "/host/plans",
        organizerToken,
        body({ spots: 60, coverImageUrl: "https://images.unsplash.com/photo-1", mode: "FIND_COMPANY", price: 0 }),
      );
      expect(res.status).toBe(201);
      const meetup = await prisma.meetup.findUniqueOrThrow({ where: { id: (res.json.plan as Json).id as string } });
      expect(meetup.groupId).toBe(clubId);
      expect(meetup.hostType).toBe("COMMUNITY");
    });
  });

  it("shows the club page and follows it", async () => {
    if (!reachable) return;
    await withTestServer(async (base) => {
      const list = await api(base, "GET", "/clubs", memberToken);
      const card = (list.json.clubs as Json[]).find((c) => c.id === clubId)!;
      expect(card.verified).toBe(true);
      expect(card.following).toBe(false);
      expect(JSON.stringify(list.json)).not.toContain(membersGroupSlug("Hyderabad"));

      const follow = await api(base, "PUT", `/clubs/${clubId}/follow`, memberToken);
      expect(follow.json).toMatchObject({ following: true, followers: 1 });

      const page = await api(base, "GET", `/clubs/omar-run-${stamp}`, memberToken);
      const club = page.json.club as Json;
      expect(club.following).toBe(true);
      expect((club.nextPlan as Json).title).toBe("Sunday padel doubles");
      expect((club.stats as Json).showUpPct).toBeNull();

      const unfollow = await api(base, "DELETE", `/clubs/${clubId}/follow`, memberToken);
      expect(unfollow.json).toMatchObject({ following: false, followers: 0 });
    });
  });

  it("lets the host see guests, check them in at the door, and shows it in activity", async () => {
    if (!reachable) return;
    const host = await makeUser("Hana");
    const guest = await makeUser("Gopal");
    const stranger = await makeUser("Sid");
    const groupId = (await prisma.meetupGroup.findFirstOrThrow({ where: { slug: membersGroupSlug("Hyderabad") } })).id;
    const plan = await prisma.meetup.create({
      data: {
        groupId,
        kind: "FREE",
        status: "PUBLISHED",
        hostType: "MEMBER",
        hostUserId: host.id,
        title: "Door test",
        publicLocation: "Cafe",
        startsAt: new Date(Date.now() + HOUR),
        capacity: 4,
      },
    });
    await withTestServer(async (base) => {
      const joined = await api(base, "POST", `/meetups/${plan.id}/registrations`, guest.token, { seats: 2 });
      expect(joined.status).toBeLessThan(300);
      const reg = await prisma.meetupRegistration.findFirstOrThrow({ where: { meetupId: plan.id, userId: guest.id } });

      // Only the host may see the guest list.
      expect((await api(base, "GET", `/host/plans/${plan.id}`, stranger.token)).status).toBe(404);
      const detail = await api(base, "GET", `/host/plans/${plan.id}`, host.token);
      expect(detail.json.door).toBe("open");
      expect(detail.json.totals).toEqual({ seats: 2, checkedInSeats: 0 });

      const bad = await api(base, "POST", `/host/plans/${plan.id}/check-in`, host.token, { code: "NOPE1234" });
      expect(bad.status).toBe(404);
      const ok = await api(base, "POST", `/host/plans/${plan.id}/check-in`, host.token, { code: reg.checkInCode!.toLowerCase() });
      expect(ok.json).toMatchObject({ firstName: "Gopal", seats: 2, alreadyCheckedIn: false });
      const again = await api(base, "POST", `/host/plans/${plan.id}/check-in`, host.token, { registrationId: reg.id });
      expect(again.json.alreadyCheckedIn).toBe(true);

      const overview = await api(base, "GET", "/host/overview", host.token);
      const row = (overview.json.upcoming as Json[]).find((p) => p.id === plan.id)!;
      expect(row).toMatchObject({ sold: 2, checkedIn: 2, door: "open" });

      const activity = await api(base, "GET", "/activity", host.token);
      const items = activity.json.items as Json[];
      expect(items.some((i) => i.kind === "joined" && String(i.title).startsWith("Gopal"))).toBe(true);
    });
  });
  it("sends one guest their ticket, privately, with a note in the plan chat", async () => {
    if (!reachable) return;
    const host = await makeUser("Tara");
    const guest = await makeUser("Ravi");
    const other = await makeUser("Usha");
    const groupId = (await prisma.meetupGroup.findFirstOrThrow({ where: { slug: membersGroupSlug("Hyderabad") } })).id;
    const plan = await prisma.meetup.create({
      data: {
        groupId,
        kind: "FREE",
        status: "PUBLISHED",
        hostType: "MEMBER",
        hostUserId: host.id,
        title: "Ticket test",
        publicLocation: "PVR Inorbit",
        startsAt: new Date(Date.now() + 3 * HOUR),
        capacity: 4,
      },
    });
    // A tiny valid PNG, as the app would upload a ticket photo.
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    await withTestServer(async (base) => {
      for (const u of [guest, other]) {
        expect((await api(base, "POST", `/meetups/${plan.id}/registrations`, u.token, { seats: 1 })).status).toBeLessThan(300);
      }
      const reg = await prisma.meetupRegistration.findFirstOrThrow({ where: { meetupId: plan.id, userId: guest.id } });
      const up = await api(base, "POST", "/media", host.token, { mime: "image/png", data: png });
      expect(up.status).toBe(201);
      const media = up.json.url as string;

      // Someone else's upload can't be sent, and only the host may send.
      const theirs = await api(base, "POST", "/media", guest.token, { mime: "image/png", data: png });
      expect((await api(base, "POST", `/host/plans/${plan.id}/tickets`, host.token, { registrationId: reg.id, media: theirs.json.url })).status).toBe(400);
      expect((await api(base, "POST", `/host/plans/${plan.id}/tickets`, guest.token, { registrationId: reg.id, media })).status).toBe(404);

      const sent = await api(base, "POST", `/host/plans/${plan.id}/tickets`, host.token, { registrationId: reg.id, media });
      expect(sent.status).toBe(201);
      expect(sent.json).toMatchObject({ firstName: "Ravi", replaced: false });

      expect((await api(base, "GET", `/meetups/${plan.id}/ticket`, guest.token)).status).toBe(200);
      expect((await api(base, "GET", `/meetups/${plan.id}/ticket`, other.token)).status).toBe(404);
      expect((await api(base, "GET", `/host/plans/${plan.id}/tickets/${reg.id}`, host.token)).status).toBe(200);

      const detail = await api(base, "GET", `/host/plans/${plan.id}`, host.token);
      const guests = detail.json.guests as Json[];
      expect(guests.find((g) => g.registrationId === reg.id)!.ticketSent).toBe(true);
      expect(guests.filter((g) => g.ticketSent).length).toBe(1);

      const note = await prisma.meetupMessage.findFirstOrThrow({ where: { meetupId: plan.id }, orderBy: { createdAt: "desc" } });
      expect(note.body).toBe("🎟️ Ravi, your ticket is in your pass.");
    });
  });
});
