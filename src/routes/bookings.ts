import { Router } from "express";
import {
  BookingStatus,
  BookingType,
  NytoTableType,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  VerificationStatus,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import {
  PENDING_PAYMENT_TTL_MS,
  isActivelyHoldingSeat,
  seatsHoldingCapacity,
} from "../lib/bookingSeats";
import { cancelBookingAsUser } from "../lib/bookingLifecycle";
import { captureBookingPayment } from "../lib/captureBookingPayment";
import { expireStalePendingHolds } from "../lib/expireStalePendingHolds";
import {
  bookingSnapshotColumns,
  heldQuote,
  MAX_PARTY_SEATS,
  quote,
} from "../lib/pricing";
import { getBookingReveal } from "../lib/tableReveal";
import { lockSupperTableForInventory } from "../lib/tableInventoryLock";
import {
  assertRazorpayPaymentMatchesOrder,
  createRazorpayOrder,
  isRazorpayConfigured,
  paymentMode,
  verifyRazorpayPaymentSignature,
} from "../lib/razorpay";
import { env, stubPayAllowed } from "../config/env";
import { requireAuth, type AuthedRequest } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { validateBody } from "../middleware/validate";
import {
  assertBookingAllowed,
  classifyGender,
} from "../lib/tableBookingRules";
import { assertSeatingMatch } from "../lib/matching";
import { isOpenForNewSeats } from "../lib/tableInventoryStatus";

export const bookingsRouter = Router();

const createSchema = z.object({
  tableId: z.string().min(1),
  bookingType: z.enum(["SOLO", "GROUP", "COUPLE"]),
  seatsBooked: z.number().int().min(1).max(MAX_PARTY_SEATS),
  /** Close the rest of the table to strangers (squads on an empty table). */
  lockRemaining: z.boolean().optional().default(false),
});

const paySchema = z.object({
  method: z.enum(["UPI", "CARD"]),
});

const razorpayConfirmSchema = z.object({
  razorpay_order_id: z.string().min(1),
  razorpay_payment_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
});

bookingsRouter.use(requireAuth);

async function assertPayableBooking(bookingId: string, userId: string) {
  await expireStalePendingHolds({ bookingIds: [bookingId] });
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: { table: true, payment: true },
  });
  if (!booking) throw new AppError("Booking not found", 404);
  if (booking.userId !== userId) throw new AppError("Forbidden", 403);
  if (booking.status === BookingStatus.CANCELLED) {
    throw new AppError("Payment hold expired — create a new booking", 409);
  }
  if (booking.status !== BookingStatus.PENDING_PAYMENT) {
    throw new AppError("Booking is not awaiting payment");
  }
  return booking;
}

bookingsRouter.get("/payment-config", async (_req, res) => {
  const mode = paymentMode();
  res.json({
    ok: true,
    mode,
    keyId: mode === "razorpay" ? env.RAZORPAY_KEY_ID : null,
  });
});

bookingsRouter.get("/me", async (req: AuthedRequest, res, next) => {
  try {
    await expireStalePendingHolds({ userId: req.userId });
    const bookings = await prisma.booking.findMany({
      where: { userId: req.userId },
      include: {
        table: { include: { venue: true } },
        payment: true,
      },
      orderBy: { createdAt: "desc" },
    });
    res.json({ ok: true, bookings });
  } catch (err) {
    next(err);
  }
});

bookingsRouter.post(
  "/",
  validateBody(createSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const body = req.body as z.infer<typeof createSchema>;
      const userId = req.userId!;

      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          gender: true,
          dateOfBirth: true,
          interests: true,
          socialEnergy: true,
          conversationStyle: true,
          verificationStatus: true,
        },
      });

      const { booking, money, seatPrice } = await prisma.$transaction(
        async (tx) => {
          try {
            await lockSupperTableForInventory(tx, body.tableId);
          } catch (err) {
            if (err instanceof Error && err.message === "TABLE_LOCK_MISS") {
              throw new AppError("Table not found", 404);
            }
            throw err;
          }

          await expireStalePendingHolds({ tableId: body.tableId, tx });

          const existingOpen = await tx.booking.findFirst({
            where: {
              userId,
              tableId: body.tableId,
              status: {
                in: [BookingStatus.PENDING_PAYMENT, BookingStatus.CONFIRMED],
              },
            },
            select: { id: true, status: true },
          });
          if (existingOpen) {
            throw new AppError(
              existingOpen.status === BookingStatus.CONFIRMED
                ? "You already have a confirmed booking on this table"
                : "You already have a pending booking on this table",
              409,
            );
          }

          const table = await tx.supperTable.findUnique({
            where: { id: body.tableId },
            include: {
              venue: { select: { id: true, isActive: true } },
              bookings: {
                select: {
                  seatsBooked: true,
                  lockedSeats: true,
                  status: true,
                  createdAt: true,
                  bookingType: true,
                  user: {
                    select: {
                      gender: true,
                      dateOfBirth: true,
                      interests: true,
                      socialEnergy: true,
                      conversationStyle: true,
                    },
                  },
                },
              },
            },
          });
          if (!table) throw new AppError("Table not found", 404);
          if (!table.venue.isActive) {
            throw new AppError("This venue is not accepting bookings", 403);
          }
          if (
            table.tableType === NytoTableType.WOMEN_LED &&
            user?.verificationStatus !== VerificationStatus.APPROVED
          ) {
            throw new AppError(
              "Women-Led tables require verified identity before booking",
              403,
            );
          }
          if (!isOpenForNewSeats(table.status)) {
            throw new AppError("This table is not open for booking");
          }
          if (table.startsAt <= new Date()) {
            throw new AppError("This table has already started");
          }
          if (new Date() < table.bookingOpensAt) {
            throw new AppError(
              `Booking opens ${table.bookingOpensAt.toISOString()}`,
              403,
            );
          }

          const seatsTaken = seatsHoldingCapacity(table.bookings);
          const seatsLeft = Math.max(table.capacity - seatsTaken, 0);
          let womenHolding = 0;
          let menHolding = 0;
          for (const b of table.bookings) {
            if (!isActivelyHoldingSeat(b)) continue;
            const bucket = classifyGender(b.user.gender);
            if (bucket === "WOMAN") womenHolding += b.seatsBooked;
            if (bucket === "MAN") menHolding += b.seatsBooked;
          }

          try {
            assertBookingAllowed({
              tableType: table.tableType,
              bookingType: body.bookingType,
              seatsBooked: body.seatsBooked,
              seatsLeft,
              capacity: table.capacity,
              lockRemaining: body.lockRemaining,
              othersHolding: seatsTaken,
              userGender: user?.gender,
              womenHolding,
              menHolding,
            });
            assertSeatingMatch({
              tableType: table.tableType,
              me: {
                dateOfBirth: user?.dateOfBirth,
                interests: user?.interests,
                socialEnergy: user?.socialEnergy,
                conversationStyle: user?.conversationStyle,
              },
              peers: table.bookings
                .filter((b) => isActivelyHoldingSeat(b))
                .map((b) => ({
                  dateOfBirth: b.user.dateOfBirth,
                  interests: b.user.interests,
                  socialEnergy: b.user.socialEnergy,
                  conversationStyle: b.user.conversationStyle,
                })),
            });
          } catch (err) {
            throw new AppError(
              err instanceof Error ? err.message : "Booking not allowed",
              400,
            );
          }

          if (body.seatsBooked > seatsLeft) {
            throw new AppError("Not enough seats left on this table", 409);
          }

          const lockedSeats = body.lockRemaining ? seatsLeft - body.seatsBooked : 0;
          const pricing = quote({
            unitPrice: table.seatPrice,
            seats: body.seatsBooked,
            privateHold: lockedSeats > 0,
          });
          const created = await tx.booking.create({
            data: {
              userId,
              tableId: table.id,
              bookingType: body.bookingType as BookingType,
              seatsBooked: body.seatsBooked,
              lockedSeats,
              status: BookingStatus.PENDING_PAYMENT,
              ...bookingSnapshotColumns(pricing),
            },
            include: {
              table: { include: { venue: true } },
            },
          });

          return {
            booking: created,
            money: pricing,
            seatPrice: table.seatPrice,
          };
        },
      );

      res.status(201).json({
        ok: true,
        booking,
        pricing: {
          seatPrice,
          seatsBooked: body.seatsBooked,
          ...money,
        },
        holdExpiresInMs: PENDING_PAYMENT_TTL_MS,
      });
    } catch (err) {
      next(err);
    }
  },
);

/** Create Razorpay order for checkout (Test or Live keys). */
bookingsRouter.post(
  "/:id/razorpay/order",
  async (req: AuthedRequest, res, next) => {
    try {
      if (!isRazorpayConfigured()) {
        throw new AppError(
          "Razorpay is not configured. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.",
          503,
        );
      }

      const id = String(req.params.id);
      const booking = await assertPayableBooking(id, req.userId!);
      const money = heldQuote(booking, booking.table.seatPrice, booking.seatsBooked);

      const order = await createRazorpayOrder({
        amountInr: money.total,
        receipt: booking.id,
        notes: {
          bookingId: booking.id,
          userId: booking.userId,
          tableId: booking.tableId,
        },
      });

      await prisma.payment.upsert({
        where: { bookingId: booking.id },
        create: {
          bookingId: booking.id,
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
        bookingId: booking.id,
        pricing: money,
      });
    } catch (err) {
      next(err);
    }
  },
);

/** Verify Razorpay checkout success — never trust the client alone. */
bookingsRouter.post(
  "/:id/razorpay/confirm",
  validateBody(razorpayConfirmSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      if (!isRazorpayConfigured()) {
        throw new AppError("Razorpay is not configured", 503);
      }

      const id = String(req.params.id);
      const body = req.body as z.infer<typeof razorpayConfirmSchema>;

      const booking = await prisma.booking.findUnique({
        where: { id },
        include: { payment: true },
      });
      if (!booking) throw new AppError("Booking not found", 404);
      if (booking.userId !== req.userId) throw new AppError("Forbidden", 403);

      if (
        booking.payment?.providerRef &&
        booking.payment.providerRef !== body.razorpay_order_id &&
        booking.status === BookingStatus.PENDING_PAYMENT
      ) {
        throw new AppError("Order mismatch — create a new payment order", 409);
      }

      const valid = verifyRazorpayPaymentSignature({
        orderId: body.razorpay_order_id,
        paymentId: body.razorpay_payment_id,
        signature: body.razorpay_signature,
      });
      if (!valid) throw new AppError("Invalid payment signature", 400);

      const payable = await assertPayableBooking(id, req.userId!);
      const money = heldQuote(payable, payable.table.seatPrice, payable.seatsBooked);
      try {
        await assertRazorpayPaymentMatchesOrder({
          orderId: body.razorpay_order_id,
          paymentId: body.razorpay_payment_id,
          expectedAmountInr: money.total,
        });
      } catch (err) {
        throw new AppError(
          err instanceof Error ? err.message : "Razorpay payment mismatch",
          400,
        );
      }

      const captured = await captureBookingPayment({
        bookingId: id,
        userId: req.userId!,
        provider: PaymentProvider.RAZORPAY,
        providerRef: body.razorpay_payment_id,
        method: PaymentMethod.UNKNOWN,
      });

      res.json({
        ok: true,
        booking: captured.booking,
        pricing: captured.pricing,
        checkInCode: captured.checkInCode,
        paymentRef: body.razorpay_payment_id,
        alreadyCaptured: captured.alreadyCaptured,
      });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * Dev stub payment — only when Razorpay keys are missing AND stub pay is allowed.
 * Never available in production. Opt in with ALLOW_STUB_PAY=true.
 */
bookingsRouter.post(
  "/:id/pay",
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
      await assertPayableBooking(id, req.userId!);

      const method = (req.body as z.infer<typeof paySchema>).method;
      const providerRef = `nyto_stub_${method.toLowerCase()}_${Date.now()}`;

      const captured = await captureBookingPayment({
        bookingId: id,
        userId: req.userId!,
        provider: PaymentProvider.STUB,
        providerRef,
        method: method as PaymentMethod,
      });

      res.json({
        ok: true,
        mode: "stub",
        booking: captured.booking,
        pricing: captured.pricing,
        paymentRef: providerRef,
        checkInCode: captured.checkInCode,
      });
    } catch (err) {
      next(err);
    }
  },
);

bookingsRouter.post("/:id/cancel", async (req: AuthedRequest, res, next) => {
  try {
    const id = String(req.params.id);
    const booking = await cancelBookingAsUser(id, req.userId!);
    res.json({ ok: true, booking });
  } catch (err) {
    next(err);
  }
});

bookingsRouter.get("/:id/reveal", async (req: AuthedRequest, res, next) => {
  try {
    const id = String(req.params.id);
    const reveal = await getBookingReveal({
      bookingId: id,
      userId: req.userId!,
    });
    res.json({ ok: true, reveal });
  } catch (err) {
    next(err);
  }
});

bookingsRouter.get("/:id", async (req: AuthedRequest, res, next) => {
  try {
    const id = String(req.params.id);
    await expireStalePendingHolds({ bookingIds: [id] });
    const booking = await prisma.booking.findUnique({
      where: { id },
      include: {
        table: { include: { venue: true, menu: true } },
        payment: true,
      },
    });
    if (!booking) throw new AppError("Booking not found", 404);
    if (booking.userId !== req.userId) throw new AppError("Forbidden", 403);

    const money = heldQuote(booking, booking.table.seatPrice, booking.seatsBooked);
    res.json({
      ok: true,
      booking,
      pricing: money,
      /** Door proof — only returned to the booking owner. */
      checkInCode: booking.checkInCode,
    });
  } catch (err) {
    next(err);
  }
});
