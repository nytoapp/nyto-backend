import { ticketFor } from "../lib/hosting/manage";
import { publicUserBrief } from "../lib/tableChat";
import { PAYMENT_REFUNDED_MESSAGE, settleRazorpayPayment } from "../lib/payments/settleRazorpayPayment";
import { Router } from "express";
import {
  MeetupKind,
  MeetupRegistrationStatus,
  MeetupStatus,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  VerificationStatus,
} from "@prisma/client";
import { z } from "zod";
import { env, stubPayAllowed } from "../config/env";
import {
  MEETUP_PENDING_PAYMENT_TTL_MS,
  captureMeetupPayment,
  cancelMeetupRegistrationAsUser,
  expireStaleMeetupHolds,
  registerForMeetup,
  serializeMeetupForUser,
} from "../lib/meetupLifecycle";
import { prisma } from "../lib/prisma";
import { heldQuote, MAX_PARTY_SEATS } from "../lib/pricing";
import {
  createRazorpayOrder,
  isRazorpayConfigured,
  paymentMode,
  verifyRazorpayPaymentSignature,
} from "../lib/razorpay";
import { checkoutPrefill } from "../lib/payments/prefill";
import {
  optionalAuth,
  requireAuth,
  type AuthedRequest,
} from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { validateBody } from "../middleware/validate";

export const meetupsRouter = Router();

const registerSchema = z.object({
  seats: z.number().int().min(1).max(MAX_PARTY_SEATS).optional().default(1),
})
  // Older app builds post no body at all: that is a 1-seat RSVP.
  .default({ seats: 1 });
meetupsRouter.use(optionalAuth);

const razorpayConfirmSchema = z.object({
  razorpay_order_id: z.string().min(1),
  razorpay_payment_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
});

const paySchema = z.object({
  method: z.enum(["UPI", "CARD"]),
});

const messageSchema = z.object({
  body: z.string().trim().min(1).max(2000),
  clientMessageId: z.string().trim().min(1).max(80).optional(),
});

meetupsRouter.get("/groups", async (req: AuthedRequest, res, next) => {
  try {
    const groups = await prisma.meetupGroup.findMany({
      where: { isActive: true },
      orderBy: { name: "asc" },
      include: {
        _count: { select: { members: true, meetups: true } },
      },
    });
    const userId = req.userId;
    let memberOf = new Set<string>();
    if (userId) {
      const mine = await prisma.meetupGroupMember.findMany({
        where: { userId },
        select: { groupId: true },
      });
      memberOf = new Set(mine.map((m) => m.groupId));
    }
    res.json({
      ok: true,
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        slug: g.slug,
        description: g.description,
        interests: g.interests,
        city: g.city,
        memberCount: g._count.members,
        meetupCount: g._count.meetups,
        joined: memberOf.has(g.id),
      })),
    });
  } catch (err) {
    next(err);
  }
});

meetupsRouter.get("/groups/:id", async (req: AuthedRequest, res, next) => {
  try {
    const id = String(req.params.id);
    const group = await prisma.meetupGroup.findUnique({
      where: { id },
      include: {
        _count: { select: { members: true } },
        meetups: {
          where: {
            status: MeetupStatus.PUBLISHED,
            startsAt: { gt: new Date() },
          },
          orderBy: { startsAt: "asc" },
          take: 50,
        },
      },
    });
    if (!group || !group.isActive) throw new AppError("Group not found", 404);

    let joined = false;
    if (req.userId) {
      const m = await prisma.meetupGroupMember.findUnique({
        where: {
          groupId_userId: { groupId: id, userId: req.userId },
        },
      });
      joined = Boolean(m);
    }

    const meetups = [];
    for (const m of group.meetups) {
      meetups.push(await serializeMeetupForUser(m.id, req.userId));
    }

    res.json({
      ok: true,
      group: {
        id: group.id,
        name: group.name,
        slug: group.slug,
        description: group.description,
        interests: group.interests,
        city: group.city,
        memberCount: group._count.members,
        joined,
      },
      meetups,
    });
  } catch (err) {
    next(err);
  }
});

meetupsRouter.post(
  "/groups/:id/membership",
  requireAuth,
  async (req: AuthedRequest, res, next) => {
    try {
      const groupId = String(req.params.id);
      const group = await prisma.meetupGroup.findUnique({ where: { id: groupId } });
      if (!group || !group.isActive) throw new AppError("Group not found", 404);
      await prisma.meetupGroupMember.upsert({
        where: {
          groupId_userId: { groupId, userId: req.userId! },
        },
        create: { groupId, userId: req.userId! },
        update: {},
      });
      res.json({ ok: true, joined: true });
    } catch (err) {
      next(err);
    }
  },
);

meetupsRouter.delete(
  "/groups/:id/membership",
  requireAuth,
  async (req: AuthedRequest, res, next) => {
    try {
      const groupId = String(req.params.id);
      await prisma.meetupGroupMember.deleteMany({
        where: { groupId, userId: req.userId! },
      });
      res.json({ ok: true, joined: false });
    } catch (err) {
      next(err);
    }
  },
);

meetupsRouter.get("/", async (req: AuthedRequest, res, next) => {
  try {
    const kindRaw = String(req.query.kind ?? "").toUpperCase();
    const groupId = typeof req.query.groupId === "string" ? req.query.groupId : undefined;
    const where = {
      status: MeetupStatus.PUBLISHED,
      startsAt: { gt: new Date() },
      ...(kindRaw === "FREE" || kindRaw === "PAID"
        ? { kind: kindRaw as MeetupKind }
        : {}),
      ...(groupId ? { groupId } : {}),
    };
    const rows = await prisma.meetup.findMany({
      where,
      orderBy: { startsAt: "asc" },
      take: 100,
      select: { id: true },
    });
    const meetups = [];
    for (const row of rows) {
      meetups.push(await serializeMeetupForUser(row.id, req.userId));
    }
    res.json({ ok: true, meetups });
  } catch (err) {
    next(err);
  }
});

/** GET /meetups/:id/ticket — the ticket the host sent me, for my eyes only. */
meetupsRouter.get("/:id/ticket", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const t = await ticketFor({ userId: req.userId!, meetupId: String(req.params.id) });
    res.set("Cache-Control", "private, no-store").json({ ok: true, mime: t.mime, data: Buffer.from(t.data).toString("base64") });
  } catch (err) {
    next(err);
  }
});

meetupsRouter.get("/registrations/me", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    await expireStaleMeetupHolds({ userId: req.userId });
    const registrations = await prisma.meetupRegistration.findMany({
      where: { userId: req.userId },
      include: {
        meetup: {
          include: {
            group: { select: { id: true, name: true, slug: true } },
            venue: { select: { id: true, name: true, area: true, city: true } },
          },
        },
        payment: true,
      },
      orderBy: { createdAt: "desc" },
    });
    res.json({
      ok: true,
      registrations: registrations.map((r) => ({
        ...r,
        meetup: {
          ...r.meetup,
          exactLocation:
            r.status === MeetupRegistrationStatus.CONFIRMED ||
            r.status === MeetupRegistrationStatus.ATTENDED
              ? r.meetup.exactLocation
              : null,
          pricing: heldQuote(r, r.meetup.ticketAmount, r.seats),
        },
      })),
    });
  } catch (err) {
    next(err);
  }
});

meetupsRouter.get("/:id", async (req: AuthedRequest, res, next) => {
  try {
    const meetup = await serializeMeetupForUser(String(req.params.id), req.userId);
    if (
      meetup.status !== MeetupStatus.PUBLISHED &&
      !meetup.myRegistration
    ) {
      throw new AppError("Meetup not found", 404);
    }
    res.json({ ok: true, meetup });
  } catch (err) {
    next(err);
  }
});

meetupsRouter.post(
  "/:id/registrations",
  requireAuth,
  validateBody(registerSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const body = req.body as z.infer<typeof registerSchema>;
      const user = await prisma.user.findUnique({
        where: { id: req.userId! },
        select: { verificationStatus: true },
      });
      const result = await registerForMeetup({
        meetupId: String(req.params.id),
        userId: req.userId!,
        verificationApproved:
          user?.verificationStatus === VerificationStatus.APPROVED,
        seats: body.seats,
      });
      const meetup = await serializeMeetupForUser(
        String(req.params.id),
        req.userId,
      );
      res.status(result.created ? 201 : 200).json({
        ok: true,
        registration: result.registration,
        meetup,
        pricing: heldQuote(
          result.registration,
          meetup?.ticketAmount ?? 0,
          result.registration.seats,
        ),
        holdExpiresInMs:
          result.registration.status === MeetupRegistrationStatus.PENDING_PAYMENT
            ? MEETUP_PENDING_PAYMENT_TTL_MS
            : null,
      });
    } catch (err) {
      next(err);
    }
  },
);

async function assertPayableRegistration(id: string, userId: string) {
  await expireStaleMeetupHolds({ registrationIds: [id] });
  const reg = await prisma.meetupRegistration.findUnique({
    where: { id },
    include: { meetup: true, payment: true },
  });
  if (!reg) throw new AppError("Registration not found", 404);
  if (reg.userId !== userId) throw new AppError("Forbidden", 403);
  if (reg.status === MeetupRegistrationStatus.CANCELLED) {
    throw new AppError("Payment hold expired — register again", 409);
  }
  if (reg.status !== MeetupRegistrationStatus.PENDING_PAYMENT) {
    throw new AppError("Registration is not awaiting payment");
  }
  return reg;
}

meetupsRouter.post(
  "/registrations/:id/razorpay/order",
  requireAuth,
  async (req: AuthedRequest, res, next) => {
    try {
      if (!isRazorpayConfigured()) {
        throw new AppError(
          "Razorpay is not configured. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.",
          503,
        );
      }
      const id = String(req.params.id);
      const reg = await assertPayableRegistration(id, req.userId!);
      const money = heldQuote(reg, reg.meetup.ticketAmount, reg.seats);
      const order = await createRazorpayOrder({
        amountInr: money.total,
        receipt: reg.id,
        notes: {
          meetupRegistrationId: reg.id,
          meetupId: reg.meetupId,
          userId: reg.userId,
        },
      });
      await prisma.payment.upsert({
        where: { meetupRegistrationId: reg.id },
        create: {
          meetupRegistrationId: reg.id,
          amount: money.total,
          currency: "INR",
          status: PaymentStatus.PENDING,
          method: PaymentMethod.UNKNOWN,
          provider: PaymentProvider.RAZORPAY,
          providerRef: order.id,
        },
        update: {
          amount: money.total,
          status: PaymentStatus.PENDING,
          provider: PaymentProvider.RAZORPAY,
          providerRef: order.id,
          capturedAt: null,
        },
      });
      res.json({
        ok: true,
        mode: "razorpay",
        keyId: env.RAZORPAY_KEY_ID,
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        registrationId: reg.id,
        pricing: money,
        prefill: await checkoutPrefill(req.userId!),
      });
    } catch (err) {
      next(err);
    }
  },
);

meetupsRouter.post(
  "/registrations/:id/razorpay/confirm",
  requireAuth,
  validateBody(razorpayConfirmSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      if (!isRazorpayConfigured()) {
        throw new AppError("Razorpay is not configured", 503);
      }
      const id = String(req.params.id);
      const body = req.body as z.infer<typeof razorpayConfirmSchema>;
      const valid = verifyRazorpayPaymentSignature({
        orderId: body.razorpay_order_id,
        paymentId: body.razorpay_payment_id,
        signature: body.razorpay_signature,
      });
      if (!valid) throw new AppError("Invalid payment signature", 400);

      const settled = await settleRazorpayPayment({
        target: { kind: "meetup", id },
        orderId: body.razorpay_order_id,
        paymentId: body.razorpay_payment_id,
        userId: req.userId!,
      });
      if (settled.outcome === "refunded") {
        throw new AppError(PAYMENT_REFUNDED_MESSAGE, 409);
      }

      const registration = await prisma.meetupRegistration.findUniqueOrThrow({
        where: { id },
        include: { meetup: true, payment: true },
      });

      res.json({
        ok: true,
        registration,
        pricing: heldQuote(registration, registration.meetup.ticketAmount, registration.seats),
        checkInCode: registration.checkInCode,
        paymentRef: body.razorpay_payment_id,
        alreadyCaptured: settled.alreadyCaptured,
        paymentMode: paymentMode(),
      });
    } catch (err) {
      next(err);
    }
  },
);

meetupsRouter.post(
  "/registrations/:id/pay",
  requireAuth,
  validateBody(paySchema),
  async (req: AuthedRequest, res, next) => {
    try {
      if (isRazorpayConfigured()) {
        throw new AppError(
          "Use Razorpay checkout (/razorpay/order + /razorpay/confirm)",
          400,
        );
      }
      if (!stubPayAllowed()) {
        throw new AppError(
          "Stub payment is disabled. Configure Razorpay or set ALLOW_STUB_PAY=true for local development.",
          503,
        );
      }
      const id = String(req.params.id);
      await assertPayableRegistration(id, req.userId!);
      const method = (req.body as z.infer<typeof paySchema>).method;
      const providerRef = `nyto_meetup_stub_${method.toLowerCase()}_${Date.now()}`;
      const captured = await captureMeetupPayment({
        registrationId: id,
        userId: req.userId!,
        provider: PaymentProvider.STUB,
        providerRef,
        method,
      });
      res.json({
        ok: true,
        registration: captured.registration,
        pricing: captured.pricing,
        checkInCode: captured.checkInCode,
        paymentRef: providerRef,
        alreadyCaptured: captured.alreadyCaptured,
        mode: "stub",
      });
    } catch (err) {
      next(err);
    }
  },
);

meetupsRouter.post(
  "/registrations/:id/cancel",
  requireAuth,
  async (req: AuthedRequest, res, next) => {
    try {
      const reason =
        typeof req.body?.reason === "string" ? req.body.reason : undefined;
      const registration = await cancelMeetupRegistrationAsUser({
        registrationId: String(req.params.id),
        userId: req.userId!,
        reason,
      });
      res.json({ ok: true, registration });
    } catch (err) {
      next(err);
    }
  },
);

meetupsRouter.get(
  "/:id/messages",
  requireAuth,
  async (req: AuthedRequest, res, next) => {
    try {
      const meetupId = String(req.params.id);
      const reg = await prisma.meetupRegistration.findUnique({
        where: {
          meetupId_userId: { meetupId, userId: req.userId! },
        },
      });
      if (
        !reg ||
        (reg.status !== MeetupRegistrationStatus.CONFIRMED &&
          reg.status !== MeetupRegistrationStatus.ATTENDED)
      ) {
        throw new AppError("Confirm registration to open chat", 403);
      }
      const messages = await prisma.meetupMessage.findMany({
        where: { meetupId },
        orderBy: { createdAt: "asc" },
        take: 200,
        include: { sender: { select: SENDER_FIELDS } },
      });
      res.json({ ok: true, messages: messages.map(withPublicSender) });
    } catch (err) {
      next(err);
    }
  },
);

meetupsRouter.post(
  "/:id/messages",
  requireAuth,
  validateBody(messageSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const meetupId = String(req.params.id);
      const body = req.body as z.infer<typeof messageSchema>;
      const reg = await prisma.meetupRegistration.findUnique({
        where: {
          meetupId_userId: { meetupId, userId: req.userId! },
        },
      });
      if (
        !reg ||
        (reg.status !== MeetupRegistrationStatus.CONFIRMED &&
          reg.status !== MeetupRegistrationStatus.ATTENDED)
      ) {
        throw new AppError("Confirm registration to open chat", 403);
      }

      if (body.clientMessageId) {
        const existing = await prisma.meetupMessage.findFirst({
          where: { meetupId, senderId: req.userId!, clientMessageId: body.clientMessageId },
          include: { sender: { select: SENDER_FIELDS } },
        });
        if (existing) {
          return res.json({ ok: true, message: withPublicSender(existing), deduped: true });
        }
      }

      const message = await prisma.meetupMessage.create({
        data: {
          meetupId,
          senderId: req.userId!,
          body: body.body,
          clientMessageId: body.clientMessageId,
        },
        include: { sender: { select: SENDER_FIELDS } },
      });
      res.status(201).json({ ok: true, message: withPublicSender(message) });
    } catch (err) {
      next(err);
    }
  },
);

const SENDER_FIELDS = { id: true, firstName: true, fullName: true } as const;

/** Chat messages carry the sender's public brief only (first name, initial). */
function withPublicSender<T extends { sender: { id: string; firstName: string | null; fullName: string } }>(
  message: T,
) {
  return { ...message, sender: publicUserBrief(message.sender) };
}
