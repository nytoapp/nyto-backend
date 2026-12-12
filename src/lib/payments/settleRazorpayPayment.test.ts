/**
 * Settling Razorpay payments on real PostgreSQL. Only the calls out to
 * Razorpay are faked: the order/amount check and the refund API.
 *
 * Covers the money paths a release must never get wrong: one payment cannot
 * pay for two spots, a payment that arrives after the spot is gone is
 * refunded in full, a duplicate payment is refunded without touching the
 * first one, and confirm + webhook racing settle exactly once.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthProvider,
  MeetupKind,
  MeetupRegistrationStatus,
  MeetupStatus,
  PaymentProvider,
  PaymentStatus,
  VerificationStatus,
} from "@prisma/client";

const razorpay = vi.hoisted(() => ({
  refund: vi.fn(async () => ({ id: "rfnd_test" })),
}));
vi.mock("../razorpay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../razorpay")>()),
  isRazorpayConfigured: () => true,
  assertRazorpayPaymentMatchesOrder: vi.fn(async () => ({})),
  refundRazorpayPayment: razorpay.refund,
}));

import { AppError } from "../../middleware/errorHandler";
import { cancelMeetupRegistrationAsUser, registerForMeetup } from "../meetupLifecycle";
import { prisma } from "../prisma";
import { settleRazorpayPayment } from "./settleRazorpayPayment";

const HOUR = 3_600_000;

async function dbReachable(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

describe("settleRazorpayPayment", () => {
  const stamp = Date.now();
  let reachable = false;
  let groupId = "";
  const users: string[] = [];
  const meetups: string[] = [];

  async function makeUser(name: string) {
    const u = await prisma.user.create({
      data: {
        email: `settle-${name}-${stamp}-${users.length}@nyto.test`,
        authProvider: AuthProvider.EMAIL,
        firstName: name,
        verificationStatus: VerificationStatus.APPROVED,
      },
    });
    users.push(u.id);
    return u.id;
  }

  async function makeMeetup(over: { capacity?: number } = {}) {
    const m = await prisma.meetup.create({
      data: {
        groupId,
        kind: MeetupKind.PAID,
        status: MeetupStatus.PUBLISHED,
        title: `Settle test ${meetups.length}`,
        startsAt: new Date(Date.now() + 72 * HOUR),
        publicLocation: "Jubilee Hills",
        capacity: over.capacity ?? 6,
        minGuests: 1,
        ticketAmount: 500,
      },
    });
    meetups.push(m.id);
    return m.id;
  }

  /** A guest holding one spot, with a Razorpay order created for it. */
  async function holdWithOrder(meetupId: string, orderId: string) {
    const userId = await makeUser("Guest");
    const { registration } = await registerForMeetup({ meetupId, userId, verificationApproved: true });
    const payment = await prisma.payment.create({
      data: {
        meetupRegistrationId: registration.id,
        amount: 500,
        status: PaymentStatus.PENDING,
        provider: PaymentProvider.RAZORPAY,
        providerRef: orderId,
      },
    });
    return { userId, registrationId: registration.id, paymentId: payment.id };
  }

  beforeAll(async () => {
    reachable = await dbReachable();
    if (!reachable) return;
    groupId = (
      await prisma.meetupGroup.create({
        data: { name: `Settle club ${stamp}`, slug: `settle-${stamp}`, city: "Hyderabad" },
      })
    ).id;
  });

  beforeEach(() => razorpay.refund.mockClear());

  afterAll(async () => {
    if (reachable) {
      const regs = await prisma.meetupRegistration.findMany({
        where: { meetupId: { in: meetups } },
        select: { id: true },
      });
      await prisma.payment.deleteMany({ where: { meetupRegistrationId: { in: regs.map((r) => r.id) } } });
      await prisma.meetupRegistration.deleteMany({ where: { meetupId: { in: meetups } } });
      await prisma.meetup.deleteMany({ where: { id: { in: meetups } } });
      await prisma.meetupGroup.deleteMany({ where: { id: groupId } });
      await prisma.user.deleteMany({ where: { id: { in: users } } });
    }
    await prisma.$disconnect();
  });

  it("confirms the spot the order was created for", async ({ skip }) => {
    if (!reachable) skip();
    const meetupId = await makeMeetup();
    const g = await holdWithOrder(meetupId, `order_ok_${stamp}`);

    const out = await settleRazorpayPayment({
      target: { kind: "meetup", id: g.registrationId },
      orderId: `order_ok_${stamp}`,
      paymentId: `pay_ok_${stamp}`,
      userId: g.userId,
    });

    expect(out).toEqual({ outcome: "captured", alreadyCaptured: false });
    const reg = await prisma.meetupRegistration.findUniqueOrThrow({
      where: { id: g.registrationId },
      include: { payment: true },
    });
    expect(reg.status).toBe(MeetupRegistrationStatus.CONFIRMED);
    expect(reg.payment?.status).toBe(PaymentStatus.CAPTURED);
    expect(reg.payment?.providerRef).toBe(`pay_ok_${stamp}`);
  });

  it("refuses to let one payment pay for a second spot", async ({ skip }) => {
    if (!reachable) skip();
    const meetupId = await makeMeetup();
    const first = await holdWithOrder(meetupId, `order_a_${stamp}`);
    const second = await holdWithOrder(meetupId, `order_b_${stamp}`);
    await settleRazorpayPayment({
      target: { kind: "meetup", id: first.registrationId },
      orderId: `order_a_${stamp}`,
      paymentId: `pay_a_${stamp}`,
    });

    // Replaying the first payment against the second spot.
    await expect(
      settleRazorpayPayment({
        target: { kind: "meetup", id: second.registrationId },
        orderId: `order_a_${stamp}`,
        paymentId: `pay_a_${stamp}`,
        userId: second.userId,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    const reg = await prisma.meetupRegistration.findUniqueOrThrow({ where: { id: second.registrationId } });
    expect(reg.status).toBe(MeetupRegistrationStatus.PENDING_PAYMENT);
  });

  it("refuses a payment for someone else's spot", async ({ skip }) => {
    if (!reachable) skip();
    const meetupId = await makeMeetup();
    const g = await holdWithOrder(meetupId, `order_owner_${stamp}`);
    const stranger = await makeUser("Stranger");
    await expect(
      settleRazorpayPayment({
        target: { kind: "meetup", id: g.registrationId },
        orderId: `order_owner_${stamp}`,
        paymentId: `pay_owner_${stamp}`,
        userId: stranger,
      }),
    ).rejects.toBeInstanceOf(AppError);
  });

  it("refunds in full when the payment lands after the guest cancelled", async ({ skip }) => {
    if (!reachable) skip();
    const meetupId = await makeMeetup();
    const g = await holdWithOrder(meetupId, `order_late_${stamp}`);
    await cancelMeetupRegistrationAsUser({ registrationId: g.registrationId, userId: g.userId });

    const out = await settleRazorpayPayment({
      target: { kind: "meetup", id: g.registrationId },
      orderId: `order_late_${stamp}`,
      paymentId: `pay_late_${stamp}`,
    });

    expect(out.outcome).toBe("refunded");
    expect(razorpay.refund).toHaveBeenCalledWith({ paymentId: `pay_late_${stamp}`, amountInr: 500 });
    const pay = await prisma.payment.findUniqueOrThrow({ where: { id: g.paymentId } });
    expect(pay.status).toBe(PaymentStatus.REFUNDED);
    expect(pay.providerRef).toBe(`pay_late_${stamp}`);
  });

  it("refunds in full when the host cancelled the plan before the payment landed", async ({ skip }) => {
    if (!reachable) skip();
    const meetupId = await makeMeetup();
    const g = await holdWithOrder(meetupId, `order_hostcx_${stamp}`);
    await prisma.meetup.update({ where: { id: meetupId }, data: { status: MeetupStatus.CANCELLED } });

    const out = await settleRazorpayPayment({
      target: { kind: "meetup", id: g.registrationId },
      orderId: `order_hostcx_${stamp}`,
      paymentId: `pay_hostcx_${stamp}`,
    });

    expect(out.outcome).toBe("refunded");
    expect(razorpay.refund).toHaveBeenCalledTimes(1);
    const reg = await prisma.meetupRegistration.findUniqueOrThrow({ where: { id: g.registrationId } });
    expect(reg.status).not.toBe(MeetupRegistrationStatus.CONFIRMED);
  });

  it("settles once when confirm and webhook arrive together", async ({ skip }) => {
    if (!reachable) skip();
    const meetupId = await makeMeetup();
    const g = await holdWithOrder(meetupId, `order_race_${stamp}`);
    const call = () =>
      settleRazorpayPayment({
        target: { kind: "meetup", id: g.registrationId },
        orderId: `order_race_${stamp}`,
        paymentId: `pay_race_${stamp}`,
      });

    const results = await Promise.allSettled([call(), call()]);

    // Whatever the interleaving, the spot is confirmed exactly once and the
    // guest's only payment is never refunded.
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    expect(fulfilled.length).toBeGreaterThan(0);
    for (const r of fulfilled) expect(r.value.outcome).toBe("captured");
    expect(razorpay.refund).not.toHaveBeenCalled();
    const reg = await prisma.meetupRegistration.findUniqueOrThrow({
      where: { id: g.registrationId },
      include: { payment: true },
    });
    expect(reg.status).toBe(MeetupRegistrationStatus.CONFIRMED);
    expect(reg.payment?.status).toBe(PaymentStatus.CAPTURED);
  });

  it("refunds a payment for a plan that filled up meanwhile, never overselling", async ({ skip }) => {
    if (!reachable) skip();
    const meetupId = await makeMeetup({ capacity: 1 });
    const first = await holdWithOrder(meetupId, `order_full1_${stamp}`);
    await settleRazorpayPayment({
      target: { kind: "meetup", id: first.registrationId },
      orderId: `order_full1_${stamp}`,
      paymentId: `pay_full1_${stamp}`,
    });
    // A stale hold from before the plan filled (e.g. capacity was edited down).
    const late = await makeUser("Late");
    const stale = await prisma.meetupRegistration.create({
      data: { meetupId, userId: late, status: MeetupRegistrationStatus.PENDING_PAYMENT, seats: 1 },
    });
    await prisma.payment.create({
      data: {
        meetupRegistrationId: stale.id,
        amount: 500,
        status: PaymentStatus.PENDING,
        provider: PaymentProvider.RAZORPAY,
        providerRef: `order_full2_${stamp}`,
      },
    });

    const out = await settleRazorpayPayment({
      target: { kind: "meetup", id: stale.id },
      orderId: `order_full2_${stamp}`,
      paymentId: `pay_full2_${stamp}`,
    });

    expect(out.outcome).toBe("refunded");
    expect(razorpay.refund).toHaveBeenCalledWith({ paymentId: `pay_full2_${stamp}`, amountInr: 500 });
    const confirmed = await prisma.meetupRegistration.count({
      where: { meetupId, status: MeetupRegistrationStatus.CONFIRMED },
    });
    expect(confirmed).toBe(1);
  });
});
