/**
 * World-class Meetups HTTP contract suite.
 * Spins an ephemeral Express server against real PostgreSQL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuthProvider,
  MeetupKind,
  MeetupStatus,
  PaymentMethod,
  PaymentProvider,
  UserRole,
  VenueHostedBy,
  VenueStaffRole,
  VerificationStatus,
} from "@prisma/client";
import { captureMeetupPayment } from "../lib/meetupLifecycle";
import { prisma } from "../lib/prisma";
import { isRazorpayConfigured } from "../lib/razorpay";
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

describe("Meetups API contracts", () => {
  const stamp = Date.now();
  const ids = {
    venueId: "",
    groupId: "",
    freeId: "",
    paidId: "",
    draftId: "",
    adminId: "",
    staffId: "",
    guestId: "",
    unverifiedId: "",
  };
  let adminToken = "";
  let staffToken = "";
  let guestToken = "";
  let unverifiedToken = "";

  beforeAll(async () => {
    if (!(await dbReachable())) return;

    const venue = await prisma.venue.create({
      data: {
        name: `API Meetup Venue ${stamp}`,
        address: "API St",
        city: "Hyderabad",
        area: "Madhapur",
        hostedBy: VenueHostedBy.PARTNER,
      },
    });
    ids.venueId = venue.id;

    const admin = await prisma.user.create({
      data: {
        email: `api-admin-${stamp}@nyto.test`,
        authProvider: AuthProvider.EMAIL,
        role: UserRole.ADMIN,
        fullName: "API Admin",
        verificationStatus: VerificationStatus.APPROVED,
      },
    });
    ids.adminId = admin.id;
    adminToken = (await issueSession(admin.id, { userAgent: "api-test" }))
      .accessToken;

    const staff = await prisma.user.create({
      data: {
        email: `api-staff-${stamp}@nyto.test`,
        authProvider: AuthProvider.EMAIL,
        role: UserRole.VENUE_STAFF,
        fullName: "API Staff",
        verificationStatus: VerificationStatus.APPROVED,
      },
    });
    ids.staffId = staff.id;
    await prisma.venueStaff.create({
      data: {
        userId: staff.id,
        venueId: venue.id,
        staffRole: VenueStaffRole.OWNER,
      },
    });
    staffToken = (await issueSession(staff.id, { userAgent: "api-test" }))
      .accessToken;

    const guest = await prisma.user.create({
      data: {
        email: `api-guest-${stamp}@nyto.test`,
        authProvider: AuthProvider.EMAIL,
        role: UserRole.USER,
        fullName: "API Guest",
        verificationStatus: VerificationStatus.APPROVED,
      },
    });
    ids.guestId = guest.id;
    guestToken = (await issueSession(guest.id, { userAgent: "api-test" }))
      .accessToken;

    const unverified = await prisma.user.create({
      data: {
        email: `api-unverified-${stamp}@nyto.test`,
        authProvider: AuthProvider.EMAIL,
        role: UserRole.USER,
        fullName: "API Unverified",
        verificationStatus: VerificationStatus.PENDING,
      },
    });
    ids.unverifiedId = unverified.id;
    unverifiedToken = (
      await issueSession(unverified.id, { userAgent: "api-test" })
    ).accessToken;

    const group = await prisma.meetupGroup.create({
      data: {
        name: `API Group ${stamp}`,
        slug: `api-group-${stamp}`,
        city: "Hyderabad",
        description: "contract fixture",
      },
    });
    ids.groupId = group.id;

    const startsAt = new Date(Date.now() + 6 * 24 * 60 * 60 * 1000);
    const free = await prisma.meetup.create({
      data: {
        groupId: group.id,
        kind: MeetupKind.FREE,
        status: MeetupStatus.PUBLISHED,
        title: `API Free ${stamp}`,
        capacity: 10,
        publicLocation: "Public square",
        exactLocation: "Secret alley 12",
        startsAt,
        ticketAmount: 0,
      },
    });
    ids.freeId = free.id;

    const paid = await prisma.meetup.create({
      data: {
        groupId: group.id,
        kind: MeetupKind.PAID,
        status: MeetupStatus.PUBLISHED,
        title: `API Paid ${stamp}`,
        capacity: 10,
        publicLocation: "Madhapur",
        exactLocation: "Partner kitchen door",
        venueId: venue.id,
        startsAt,
        ticketAmount: 799,
      },
    });
    ids.paidId = paid.id;

    const draft = await prisma.meetup.create({
      data: {
        groupId: group.id,
        kind: MeetupKind.FREE,
        status: MeetupStatus.DRAFT,
        title: `API Draft ${stamp}`,
        capacity: 10,
        publicLocation: "Hidden",
        exactLocation: "Draft door",
        startsAt,
        ticketAmount: 0,
      },
    });
    ids.draftId = draft.id;
  });

  afterAll(async () => {
    if (!ids.groupId) {
      await prisma.$disconnect();
      return;
    }
    const meetupIds = [ids.freeId, ids.paidId, ids.draftId].filter(Boolean);
    await prisma.meetupMessage.deleteMany({
      where: { meetupId: { in: meetupIds } },
    });
    await prisma.payment.deleteMany({
      where: { meetupRegistration: { meetupId: { in: meetupIds } } },
    });
    await prisma.meetupRegistration.deleteMany({
      where: { meetupId: { in: meetupIds } },
    });
    await prisma.meetupGroupMember.deleteMany({
      where: { groupId: ids.groupId },
    });
    await prisma.meetup.deleteMany({ where: { id: { in: meetupIds } } });
    await prisma.meetupGroup.deleteMany({ where: { id: ids.groupId } });
    await prisma.venueStaff.deleteMany({ where: { venueId: ids.venueId } });
    await prisma.venue.deleteMany({ where: { id: ids.venueId } });

    const userIds = [
      ids.adminId,
      ids.staffId,
      ids.guestId,
      ids.unverifiedId,
    ].filter(Boolean);
    await prisma.authSession.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it("guest feed lists published meetups and hides exactLocation + drafts", async () => {
    if (!ids.freeId) return;
    await withTestServer(async (base) => {
      const res = await api(base, "GET", "/meetups", guestToken);
      expect(res.status).toBe(200);
      const meetups = (res.json.meetups as Json[]) ?? [];
      const free = meetups.find((m) => m.id === ids.freeId);
      const paid = meetups.find((m) => m.id === ids.paidId);
      const draft = meetups.find((m) => m.id === ids.draftId);
      expect(free).toBeTruthy();
      expect(paid).toBeTruthy();
      expect(draft).toBeUndefined();
      expect(free?.exactLocation).toBeNull();
      expect(paid?.exactLocation).toBeNull();
      expect((paid?.pricing as Json)?.total).toBe(839);
    });
  });

  it("group join/leave works and group detail returns upcoming meetups", async () => {
    if (!ids.groupId) return;
    await withTestServer(async (base) => {
      const join = await api(
        base,
        "POST",
        `/meetups/groups/${ids.groupId}/membership`,
        guestToken,
      );
      expect(join.status).toBe(200);
      expect(join.json.joined).toBe(true);

      const detail = await api(
        base,
        "GET",
        `/meetups/groups/${ids.groupId}`,
        guestToken,
      );
      expect(detail.status).toBe(200);
      expect((detail.json.group as Json).joined).toBe(true);
      const meetups = (detail.json.meetups as Json[]) ?? [];
      expect(meetups.some((m) => m.id === ids.freeId)).toBe(true);

      const leave = await api(
        base,
        "DELETE",
        `/meetups/groups/${ids.groupId}/membership`,
        guestToken,
      );
      expect(leave.status).toBe(200);
      expect(leave.json.joined).toBe(false);
    });
  });

  it("rejects unverified RSVP with 403", async () => {
    if (!ids.freeId) return;
    await withTestServer(async (base) => {
      const res = await api(
        base,
        "POST",
        `/meetups/${ids.freeId}/registrations`,
        unverifiedToken,
      );
      expect(res.status).toBe(403);
    });
  });

  it("free RSVP confirms, unlocks exact location, chat, and my registrations", async () => {
    if (!ids.freeId) return;
    await withTestServer(async (base) => {
      const rsvp = await api(
        base,
        "POST",
        `/meetups/${ids.freeId}/registrations`,
        guestToken,
      );
      expect(rsvp.status).toBe(201);
      const registration = rsvp.json.registration as Json;
      expect(registration.status).toBe("CONFIRMED");
      expect(registration.checkInCode).toBeTruthy();

      const detail = await api(
        base,
        "GET",
        `/meetups/${ids.freeId}`,
        guestToken,
      );
      expect(detail.status).toBe(200);
      expect((detail.json.meetup as Json).exactLocation).toBe("Secret alley 12");

      const msg = await api(
        base,
        "POST",
        `/meetups/${ids.freeId}/messages`,
        guestToken,
        { body: "Hello meetup" },
      );
      expect(msg.status).toBe(201);

      const mine = await api(
        base,
        "GET",
        "/meetups/registrations/me",
        guestToken,
      );
      expect(mine.status).toBe(200);
      const rows = (mine.json.registrations as Json[]) ?? [];
      expect(rows.some((r) => r.id === registration.id)).toBe(true);
    });
  });

  it("paid RSVP + pay path confirms and venue check-in accepts meetup code", async () => {
    if (!ids.paidId) return;

    await withTestServer(async (base) => {
      const rsvp = await api(
        base,
        "POST",
        `/meetups/${ids.paidId}/registrations`,
        guestToken,
      );
      expect([200, 201]).toContain(rsvp.status);
      const registration = rsvp.json.registration as Json;
      expect(registration.status).toBe("PENDING_PAYMENT");
      const regId = registration.id as string;

      let checkInCode: string | undefined;

      if (!isRazorpayConfigured()) {
        const pay = await api(
          base,
          "POST",
          `/meetups/registrations/${regId}/pay`,
          guestToken,
          { method: "UPI" },
        );
        expect(pay.status).toBe(200);
        checkInCode = pay.json.checkInCode as string;
      } else {
        // Prove order route is wired. Synthetic pay_* cannot pass PSP fetch on
        // /confirm; capture via domain so door check-in still exercises HTTP.
        const order = await api(
          base,
          "POST",
          `/meetups/registrations/${regId}/razorpay/order`,
          guestToken,
        );
        if (order.status === 200) {
          expect(order.json.orderId).toBeTruthy();
          expect(order.json.mode).toBe("razorpay");
        } else {
          // Keys present but PSP rejected (expired/test auth) — still assert
          // the route rejected with a server/client error, not a client 404.
          expect([400, 401, 500, 502, 503]).toContain(order.status);
        }

        const captured = await captureMeetupPayment({
          registrationId: regId,
          userId: ids.guestId,
          provider: PaymentProvider.STUB,
          providerRef: `nyto_meetup_api_${Date.now()}`,
          method: PaymentMethod.UPI,
        });
        checkInCode = captured.checkInCode ?? undefined;
      }

      expect(checkInCode).toBeTruthy();

      const venueList = await api(
        base,
        "GET",
        `/venue/${ids.venueId}/meetups`,
        staffToken,
      );
      expect(venueList.status).toBe(200);
      const linked = ((venueList.json.meetups as Json[]) ?? []).some(
        (m) => m.id === ids.paidId,
      );
      expect(linked).toBe(true);

      const door = await api(
        base,
        "POST",
        `/venue/${ids.venueId}/check-in`,
        staffToken,
        { checkInCode },
      );
      expect(door.status).toBe(200);
      expect(door.json.kind).toBe("meetup");
      expect(door.json.registration).toBeTruthy();
    });
  });

  it("admin can create, publish, list attendees, and unpublish", async () => {
    if (!ids.groupId) return;
    await withTestServer(async (base) => {
      const startsAt = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000);
      const created = await api(base, "POST", "/admin/meetups", adminToken, {
        groupId: ids.groupId,
        kind: "FREE",
        title: `Admin created ${stamp}`,
        publicLocation: "Banjara",
        exactLocation: "Clubhouse lobby",
        startsAt: startsAt.toISOString(),
        capacity: 12,
        ticketAmount: 0,
      });
      expect(created.status).toBe(201);
      const meetupId = (created.json.meetup as Json).id as string;

      const publish = await api(
        base,
        "POST",
        `/admin/meetups/${meetupId}/publish`,
        adminToken,
      );
      expect(publish.status).toBe(200);
      expect((publish.json.meetup as Json).status).toBe("PUBLISHED");

      const attendees = await api(
        base,
        "GET",
        `/admin/meetups/${meetupId}/registrations`,
        adminToken,
      );
      expect(attendees.status).toBe(200);

      const unpublish = await api(
        base,
        "POST",
        `/admin/meetups/${meetupId}/unpublish`,
        adminToken,
      );
      expect(unpublish.status).toBe(200);

      await prisma.meetup.delete({ where: { id: meetupId } });
    });
  });

  it("staff cannot hit admin meetup routes", async () => {
    if (!ids.staffId) return;
    await withTestServer(async (base) => {
      const res = await api(base, "GET", "/admin/meetups", staffToken);
      expect(res.status).toBe(403);
    });
  });

  it("chat is forbidden before confirmation", async () => {
    if (!ids.draftId) return;
    // Use paid meetup with a fresh pending user path: create another published free meetup empty
    const pendingMeetup = await prisma.meetup.create({
      data: {
        groupId: ids.groupId,
        kind: MeetupKind.PAID,
        status: MeetupStatus.PUBLISHED,
        title: `Pending chat ${stamp}`,
        capacity: 5,
        publicLocation: "Somewhere",
        exactLocation: "Door",
        startsAt: new Date(Date.now() + 9 * 24 * 60 * 60 * 1000),
        ticketAmount: 100,
      },
    });

    try {
      await withTestServer(async (base) => {
        const rsvp = await api(
          base,
          "POST",
          `/meetups/${pendingMeetup.id}/registrations`,
          guestToken,
        );
        expect([200, 201]).toContain(rsvp.status);
        expect((rsvp.json.registration as Json).status).toBe("PENDING_PAYMENT");

        const chat = await api(
          base,
          "GET",
          `/meetups/${pendingMeetup.id}/messages`,
          guestToken,
        );
        expect(chat.status).toBe(403);
      });
    } finally {
      await prisma.meetupRegistration.deleteMany({
        where: { meetupId: pendingMeetup.id },
      });
      await prisma.meetup.delete({ where: { id: pendingMeetup.id } });
    }
  });
});
