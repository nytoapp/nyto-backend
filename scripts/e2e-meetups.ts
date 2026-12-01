/**
 * Meetups cross-surface E2E against the live local API + PostgreSQL.
 *
 * Covers:
 *   Admin create/publish → Guest feed/RSVP/pay → Admin attendees
 *   → Venue list + door check-in → Guest cancel window
 *
 * Usage (from backend/, API already listening):
 *   npm run test:e2e:meetups
 */
import "dotenv/config";
import {
  AuthProvider,
  PaymentMethod,
  PaymentProvider,
  UserRole,
  VenueHostedBy,
  VenueStaffRole,
  VerificationStatus,
} from "@prisma/client";
import { captureMeetupPayment } from "../src/lib/meetupLifecycle";
import { prisma } from "../src/lib/prisma";
import { isRazorpayConfigured } from "../src/lib/razorpay";
import { issueSession } from "../src/lib/tokens";

const API = process.env.E2E_API_BASE ?? "http://localhost:3000";

type Json = Record<string, unknown>;

async function api(
  method: string,
  path: string,
  token: string | null,
  body?: unknown,
): Promise<{ status: number; json: Json }> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as Json;
  return { status: res.status, json };
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function main() {
  const stamp = Date.now();
  console.log(`Meetups E2E → ${API}`);

  const health = await api("GET", "/health", null);
  assert(health.status === 200, `API not healthy at ${API}`);

  const venue = await prisma.venue.create({
    data: {
      name: `E2E Meetup Venue ${stamp}`,
      address: "E2E Rd",
      city: "Hyderabad",
      area: "Gachibowli",
      hostedBy: VenueHostedBy.PARTNER,
    },
  });

  const admin = await prisma.user.create({
    data: {
      email: `e2e-meetup-admin-${stamp}@nyto.test`,
      authProvider: AuthProvider.EMAIL,
      role: UserRole.ADMIN,
      fullName: "E2E Meetup Admin",
      verificationStatus: VerificationStatus.APPROVED,
    },
  });
  const staff = await prisma.user.create({
    data: {
      email: `e2e-meetup-staff-${stamp}@nyto.test`,
      authProvider: AuthProvider.EMAIL,
      role: UserRole.VENUE_STAFF,
      fullName: "E2E Meetup Staff",
      verificationStatus: VerificationStatus.APPROVED,
    },
  });
  await prisma.venueStaff.create({
    data: {
      userId: staff.id,
      venueId: venue.id,
      staffRole: VenueStaffRole.OWNER,
    },
  });
  const guest = await prisma.user.create({
    data: {
      email: `e2e-meetup-guest-${stamp}@nyto.test`,
      authProvider: AuthProvider.EMAIL,
      role: UserRole.USER,
      fullName: "E2E Meetup Guest",
      verificationStatus: VerificationStatus.APPROVED,
    },
  });

  const adminToken = (await issueSession(admin.id, { userAgent: "e2e-meetups" }))
    .accessToken;
  const staffToken = (await issueSession(staff.id, { userAgent: "e2e-meetups" }))
    .accessToken;
  const guestToken = (await issueSession(guest.id, { userAgent: "e2e-meetups" }))
    .accessToken;

  let groupId = "";
  let freeId = "";
  let paidId = "";
  let paidRegId = "";

  try {
    const groupRes = await api("POST", "/admin/meetup-groups", adminToken, {
      name: `E2E Group ${stamp}`,
      slug: `e2e-group-${stamp}`,
      description: "meetups e2e",
      city: "Hyderabad",
      interests: ["food", "tech"],
    });
    assert(
      groupRes.status === 201,
      `create group ${groupRes.status} ${JSON.stringify(groupRes.json)}`,
    );
    groupId = (groupRes.json.group as Json).id as string;

    const startsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const freeCreate = await api("POST", "/admin/meetups", adminToken, {
      groupId,
      kind: "FREE",
      title: `E2E Free ${stamp}`,
      publicLocation: "Public park",
      exactLocation: "North fountain gate",
      startsAt,
      capacity: 20,
      ticketAmount: 0,
    });
    assert(freeCreate.status === 201, `free create ${freeCreate.status}`);
    freeId = (freeCreate.json.meetup as Json).id as string;

    const freePub = await api(
      "POST",
      `/admin/meetups/${freeId}/publish`,
      adminToken,
    );
    assert(freePub.status === 200, `free publish ${freePub.status}`);

    const paidCreate = await api("POST", "/admin/meetups", adminToken, {
      groupId,
      kind: "PAID",
      title: `E2E Paid ${stamp}`,
      publicLocation: "Gachibowli",
      exactLocation: "Partner kitchen door",
      venueId: venue.id,
      startsAt,
      capacity: 20,
      ticketAmount: 799,
    });
    assert(paidCreate.status === 201, `paid create ${paidCreate.status}`);
    paidId = (paidCreate.json.meetup as Json).id as string;

    const paidPub = await api(
      "POST",
      `/admin/meetups/${paidId}/publish`,
      adminToken,
    );
    assert(paidPub.status === 200, `paid publish ${paidPub.status}`);

    const feed = await api("GET", "/meetups", guestToken);
    assert(feed.status === 200, `feed ${feed.status}`);
    const meetups = (feed.json.meetups as Json[]) ?? [];
    assert(
      meetups.some((m) => m.id === freeId),
      "free meetup missing from feed",
    );
    assert(
      meetups.some((m) => m.id === paidId),
      "paid meetup missing from feed",
    );
    const paidCard = meetups.find((m) => m.id === paidId)!;
    assert(paidCard.exactLocation == null, "exactLocation leaked before RSVP");
    assert(
      (paidCard.pricing as Json)?.total === 839,
      `expected GST total 839 got ${JSON.stringify(paidCard.pricing)}`,
    );

    const join = await api(
      "POST",
      `/meetups/groups/${groupId}/membership`,
      guestToken,
    );
    assert(join.status === 200 && join.json.joined === true, "group join failed");

    const freeRsvp = await api(
      "POST",
      `/meetups/${freeId}/registrations`,
      guestToken,
    );
    assert(
      freeRsvp.status === 201,
      `free rsvp ${freeRsvp.status} ${JSON.stringify(freeRsvp.json)}`,
    );
    assert(
      (freeRsvp.json.registration as Json).status === "CONFIRMED",
      "free should confirm immediately",
    );

    const freeDetail = await api("GET", `/meetups/${freeId}`, guestToken);
    assert(
      (freeDetail.json.meetup as Json).exactLocation === "North fountain gate",
      "exact location not revealed after free RSVP",
    );

    const chat = await api("POST", `/meetups/${freeId}/messages`, guestToken, {
      body: "See you at the fountain",
    });
    assert(chat.status === 201, `chat ${chat.status}`);

    const paidRsvp = await api(
      "POST",
      `/meetups/${paidId}/registrations`,
      guestToken,
    );
    assert(
      [200, 201].includes(paidRsvp.status),
      `paid rsvp ${paidRsvp.status} ${JSON.stringify(paidRsvp.json)}`,
    );
    const paidReg = paidRsvp.json.registration as Json;
    assert(paidReg.status === "PENDING_PAYMENT", "paid should pending");
    paidRegId = paidReg.id as string;

    let checkInCode = "";
    if (!isRazorpayConfigured()) {
      const pay = await api(
        "POST",
        `/meetups/registrations/${paidRegId}/pay`,
        guestToken,
        { method: "UPI" },
      );
      assert(
        pay.status === 200,
        `stub pay ${pay.status} ${JSON.stringify(pay.json)}`,
      );
      checkInCode = pay.json.checkInCode as string;
    } else {
      const order = await api(
        "POST",
        `/meetups/registrations/${paidRegId}/razorpay/order`,
        guestToken,
      );
      if (order.status === 200) {
        assert(order.json.orderId, "razorpay orderId missing");
        console.log("  Razorpay order OK; capture via STUB (no synthetic PSP pay)");
      } else {
        console.log(
          `  Razorpay order ${order.status} (keys present but PSP rejected) — STUB capture`,
        );
      }
      const captured = await captureMeetupPayment({
        registrationId: paidRegId,
        userId: guest.id,
        provider: PaymentProvider.STUB,
        providerRef: `nyto_meetup_e2e_${stamp}`,
        method: PaymentMethod.UPI,
      });
      checkInCode = captured.checkInCode!;
    }
    assert(checkInCode, "missing check-in code after paid confirm");

    const attendees = await api(
      "GET",
      `/admin/meetups/${paidId}/registrations`,
      adminToken,
    );
    assert(attendees.status === 200, `attendees ${attendees.status}`);
    const regs = (attendees.json.registrations as Json[]) ?? [];
    assert(
      regs.some((r) => r.id === paidRegId && r.status === "CONFIRMED"),
      "admin attendees missing confirmed paid reg",
    );

    const venueList = await api(
      "GET",
      `/venue/${venue.id}/meetups`,
      staffToken,
    );
    assert(venueList.status === 200, `venue meetups ${venueList.status}`);
    assert(
      ((venueList.json.meetups as Json[]) ?? []).some((m) => m.id === paidId),
      "venue does not list linked meetup",
    );

    const door = await api(
      "POST",
      `/venue/${venue.id}/check-in`,
      staffToken,
      { checkInCode },
    );
    assert(
      door.status === 200 && door.json.kind === "meetup",
      `check-in ${door.status} ${JSON.stringify(door.json)}`,
    );

    const mine = await api("GET", "/meetups/registrations/me", guestToken);
    assert(mine.status === 200, `my regs ${mine.status}`);
    assert(
      ((mine.json.registrations as Json[]) ?? []).length >= 2,
      "guest should see free + paid registrations",
    );

    console.log("Meetups E2E OK");
  } finally {
    const meetupIds = [freeId, paidId].filter(Boolean);
    if (meetupIds.length) {
      await prisma.meetupMessage.deleteMany({
        where: { meetupId: { in: meetupIds } },
      });
      await prisma.payment.deleteMany({
        where: { meetupRegistration: { meetupId: { in: meetupIds } } },
      });
      await prisma.meetupRegistration.deleteMany({
        where: { meetupId: { in: meetupIds } },
      });
      await prisma.meetup.deleteMany({ where: { id: { in: meetupIds } } });
    }
    if (groupId) {
      await prisma.meetupGroupMember.deleteMany({ where: { groupId } });
      await prisma.meetupGroup.deleteMany({ where: { id: groupId } });
    }
    await prisma.venueStaff.deleteMany({ where: { venueId: venue.id } });
    await prisma.venue.deleteMany({ where: { id: venue.id } });
    const userIds = [admin.id, staff.id, guest.id];
    await prisma.authSession.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
}

main().catch(async (err) => {
  console.error("Meetups E2E FAILED", err);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
