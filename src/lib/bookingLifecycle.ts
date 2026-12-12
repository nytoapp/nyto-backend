import {
  BookingStatus,
  PaymentStatus,
  Prisma,
  TableStatus,
} from "@prisma/client";
import { prisma } from "./prisma";
import { AppError } from "../middleware/errorHandler";
import { attendanceSnapshot } from "./attendance";
import { seatsHoldingCapacity } from "./bookingSeats";
import {
  emitBookingCancelled,
  emitDoorCheckedIn,
  emitInventorySeats,
} from "./opsEvents";
import { claimAndRefundPayment } from "./paymentRefund";
import { cancelTerms, lockedMessage } from "./cancellationPolicy";
import { isOpenForNewSeats } from "./tableInventoryStatus";

async function refreshTableOpenStatus(tableId: string): Promise<void> {
  const table = await prisma.supperTable.findUnique({
    where: { id: tableId },
    include: {
      bookings: {
        select: { seatsBooked: true, lockedSeats: true, status: true, createdAt: true },
      },
    },
  });
  if (!table) return;
  if (!isOpenForNewSeats(table.status)) return;

  const taken = seatsHoldingCapacity(
    table.bookings.filter(
      (b) =>
        b.status === BookingStatus.CONFIRMED ||
        b.status === BookingStatus.ATTENDED ||
        b.status === BookingStatus.PENDING_PAYMENT,
    ),
  );

  const nextStatus =
    taken >= table.capacity ? TableStatus.MATCHING : TableStatus.OPEN;
  if (nextStatus !== table.status) {
    await prisma.supperTable.update({
      where: { id: tableId },
      data: { status: nextStatus },
    });
  }

  emitInventorySeats({
    tableId,
    venueId: table.venueId,
    seatsTaken: Math.min(taken, table.capacity),
    seatsLeft: Math.max(table.capacity - taken, 0),
    status: nextStatus,
  });
}

function adminCancelReason(reason?: string): string {
  const trimmed = reason?.trim();
  return trimmed ? `NYTO: ${trimmed.slice(0, 220)}` : "NYTO";
}

type RefundSlice = Parameters<typeof claimAndRefundPayment>[0];

async function tryRefund(payment: RefundSlice): Promise<unknown | null> {
  try {
    await claimAndRefundPayment(payment);
    return null;
  } catch (err) {
    console.error("[refund] failed after cancel", payment.id, err);
    return err;
  }
}

function refundFailed(err: unknown): AppError {
  const detail = err instanceof Error && err.message ? ` (${err.message})` : "";
  return new AppError(
    `Your booking is cancelled, but the refund didn't go through${detail}. ` +
      "Cancel again to retry the refund, or contact NYTO.",
    502,
  );
}

/** A second cancel on a cancelled-but-unrefunded booking retries the refund. */
async function retryRefund(
  bookingId: string,
  payment: RefundSlice,
): Promise<unknown> {
  const err = await tryRefund(payment);
  if (err) throw refundFailed(err);
  return prisma.booking.findUnique({
    where: { id: bookingId },
    include: { table: { include: { venue: true } }, payment: true },
  });
}

export async function cancelBookingAsUser(
  bookingId: string,
  userId: string,
): Promise<unknown> {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: { table: true, payment: true },
  });
  if (!booking) throw new AppError("Booking not found", 404);
  if (booking.userId !== userId) throw new AppError("Forbidden", 403);

  if (
    booking.status === BookingStatus.CANCELLED &&
    booking.payment?.status === PaymentStatus.CAPTURED
  ) {
    return retryRefund(bookingId, booking.payment);
  }

  if (
    booking.status === BookingStatus.CANCELLED ||
    booking.status === BookingStatus.ATTENDED ||
    booking.status === BookingStatus.NO_SHOW
  ) {
    throw new AppError("Booking cannot be cancelled");
  }

  // An unpaid hold can always be released; a confirmed seat follows the
  // cancellation policy, and the refund owed is fixed now.
  const wasCaptured = booking.payment?.status === PaymentStatus.CAPTURED;
  let refundAmount: number | null = null;
  if (booking.status === BookingStatus.CONFIRMED) {
    const terms = cancelTerms({
      startsAt: booking.table.startsAt,
      paid: wasCaptured ? (booking.payment?.amount ?? 0) : 0,
    });
    if (!terms.allowed) throw new AppError(lockedMessage(), 409);
    refundAmount = terms.refundAmount;
  }

  // Cancel in DB first so a failed refund cannot leave an "active" paid seat.
  const updated = await prisma.$transaction(async (tx) => {
    // Only cancel the booking we looked at. If a payment confirmed it in the
    // meantime (pending hold → paid), stop: the guest must see the paid seat
    // and cancel it under the refund policy, never lose it silently.
    const cancelled = await tx.booking.updateMany({
      where: { id: bookingId, status: booking.status },
      data: {
        status: BookingStatus.CANCELLED,
        cancelledAt: new Date(),
        cancelReason: "USER",
      },
    });
    if (cancelled.count === 0) {
      throw new AppError("This booking just changed. Please refresh and try again.", 409);
    }

    if (wasCaptured && booking.payment && refundAmount !== null) {
      await tx.payment.update({
        where: { id: booking.payment.id },
        data: { refundAmount },
      });
    } else if (booking.payment) {
      // Only a still-pending payment is marked failed; a capture that won
      // the race keeps its record.
      await tx.payment.updateMany({
        where: { id: booking.payment.id, status: PaymentStatus.PENDING },
        data: { status: PaymentStatus.FAILED },
      });
    }

    await tx.tableMember.deleteMany({
      where: { tableId: booking.tableId, userId: booking.userId },
    });

    return tx.booking.findUniqueOrThrow({
      where: { id: bookingId },
      include: {
        table: { include: { venue: true } },
        payment: true,
      },
    });
  });

  // The seat is already released. A failed refund must not skip the table
  // refresh or the venue event; it is surfaced after them and can be retried.
  const refundError =
    wasCaptured && updated.payment ? await tryRefund(updated.payment) : null;

  await refreshTableOpenStatus(booking.tableId);
  emitBookingCancelled({
    bookingId: updated.id,
    tableId: booking.tableId,
    venueId: updated.table.venueId,
    userId: booking.userId,
  });
  if (refundError) throw refundFailed(refundError);
  return updated;
}

export async function cancelBookingAsAdmin(
  bookingId: string,
  reason?: string,
): Promise<unknown> {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: { payment: true },
  });
  if (!booking) throw new AppError("Booking not found", 404);
  if (booking.status === BookingStatus.CANCELLED) {
    if (booking.payment?.status === PaymentStatus.CAPTURED) {
      return retryRefund(bookingId, booking.payment);
    }
    throw new AppError("Booking already cancelled");
  }
  if (booking.status === BookingStatus.ATTENDED) {
    throw new AppError("Cannot cancel an attended booking");
  }

  const wasCaptured = booking.payment?.status === PaymentStatus.CAPTURED;
  const paymentSlice = booking.payment;

  // Cancel in DB first so a failed refund cannot leave an "active" paid seat.
  const updated = await prisma.$transaction(async (tx) => {
    const next = await tx.booking.update({
      where: { id: bookingId },
      data: {
        status: BookingStatus.CANCELLED,
        cancelledAt: new Date(),
        cancelReason: adminCancelReason(reason),
      },
      include: {
        table: { include: { venue: true } },
        payment: true,
        user: {
          select: { id: true, fullName: true, phone: true, email: true },
        },
      },
    });

    if (booking.payment?.status === PaymentStatus.PENDING) {
      await tx.payment.update({
        where: { id: booking.payment.id },
        data: { status: PaymentStatus.FAILED },
      });
    }

    await tx.tableMember.deleteMany({
      where: { tableId: booking.tableId, userId: booking.userId },
    });

    return next;
  });

  // The seat is already released. A failed refund must not skip the table
  // refresh or the venue event; it is surfaced after them and can be retried.
  const refundError =
    wasCaptured && paymentSlice ? await tryRefund(paymentSlice) : null;

  await refreshTableOpenStatus(booking.tableId);
  emitBookingCancelled({
    bookingId: updated.id,
    tableId: booking.tableId,
    venueId: updated.table.venueId,
    userId: booking.userId,
  });
  if (refundError) throw refundFailed(refundError);
  return updated;
}

/**
 * Cancel a supper table and cascade: cancel open bookings + refund captured
 * payments. Blocks if guests have already checked in.
 */
export async function cancelTableAsAdmin(
  tableId: string,
  reason?: string,
): Promise<{
  table: unknown;
  cancelledBookings: number;
  refundedPayments: number;
}> {
  const table = await prisma.supperTable.findUnique({
    where: { id: tableId },
    include: {
      bookings: {
        where: {
          status: {
            in: [
              BookingStatus.PENDING_PAYMENT,
              BookingStatus.CONFIRMED,
              BookingStatus.ATTENDED,
            ],
          },
        },
        include: { payment: true },
      },
    },
  });
  if (!table) throw new AppError("Table not found", 404);
  if (table.status === TableStatus.CANCELLED) {
    throw new AppError("Session already cancelled", 409);
  }
  if (table.status === TableStatus.COMPLETED) {
    throw new AppError("Cannot cancel a completed session", 409);
  }

  if (table.bookings.some((b) => b.status === BookingStatus.ATTENDED)) {
    throw new AppError(
      "Cannot cancel a session with checked-in guests",
      409,
    );
  }

  const cancellable = table.bookings.filter(
    (b) =>
      b.status === BookingStatus.PENDING_PAYMENT ||
      b.status === BookingStatus.CONFIRMED,
  );

  let refundedPayments = 0;
  for (const booking of cancellable) {
    const hadCapture = booking.payment?.status === PaymentStatus.CAPTURED;
    await cancelBookingAsAdmin(booking.id, reason);
    if (hadCapture) refundedPayments += 1;
  }

  const updated = await prisma.supperTable.update({
    where: { id: tableId },
    data: { status: TableStatus.CANCELLED },
    include: {
      venue: { select: { id: true, name: true, city: true, area: true } },
      menu: true,
    },
  });

  return {
    table: updated,
    cancelledBookings: cancellable.length,
    refundedPayments,
  };
}

/** Refund a captured payment (PSP + ledger). Cancels the booking when still open. */
export async function refundPaymentAsAdmin(
  paymentId: string,
  reason?: string,
): Promise<unknown> {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: {
      booking: {
        include: {
          table: { include: { venue: true } },
          user: {
            select: { id: true, fullName: true, phone: true, email: true },
          },
        },
      },
    },
  });
  if (!payment) throw new AppError("Payment not found", 404);

  if (payment.status === PaymentStatus.REFUNDED) {
    return payment;
  }
  if (payment.status !== PaymentStatus.CAPTURED) {
    throw new AppError("Only captured payments can be refunded", 409);
  }

  const booking = payment.booking;
  if (!booking) {
    // Meetup registration refunds: ledger only for v1.
    await claimAndRefundPayment(payment);
  } else {
    const bookingOpen =
      booking.status !== BookingStatus.CANCELLED &&
      booking.status !== BookingStatus.ATTENDED;

    if (bookingOpen) {
      await cancelBookingAsAdmin(booking.id, reason ?? "Refund");
    } else {
      await claimAndRefundPayment(payment);
    }
  }

  return prisma.payment.findUniqueOrThrow({
    where: { id: paymentId },
    include: {
      booking: {
        include: {
          table: { include: { venue: true } },
          user: {
            select: { id: true, fullName: true, phone: true, email: true },
          },
        },
      },
    },
  });
}

export async function checkInByCode(input: {
  venueId: string;
  checkInCode: string;
}): Promise<{
  alreadyCheckedIn: boolean;
  booking?: unknown;
  registration?: unknown;
  kind?: "table" | "meetup";
}> {
  const code = input.checkInCode.trim().toUpperCase();
  const booking = await prisma.booking.findUnique({
    where: { checkInCode: code },
    include: {
      table: { include: { venue: true } },
      user: {
        select: { id: true, firstName: true, fullName: true, phone: true },
      },
      payment: true,
    },
  });

  if (!booking) {
    const { checkInMeetupByCode } = await import("./meetupLifecycle");
    const meetupResult = await checkInMeetupByCode(input);
    if (!meetupResult) throw new AppError("Invalid check-in code", 404);
    return {
      alreadyCheckedIn: meetupResult.alreadyCheckedIn,
      registration: meetupResult.registration,
      kind: "meetup",
    };
  }
  if (booking.table.venueId !== input.venueId) {
    throw new AppError("Booking is not for this venue", 403);
  }
  if (booking.status === BookingStatus.CANCELLED) {
    throw new AppError("Booking was cancelled");
  }
  if (
    booking.status !== BookingStatus.CONFIRMED &&
    booking.status !== BookingStatus.ATTENDED &&
    booking.status !== BookingStatus.NO_SHOW
  ) {
    throw new AppError("Booking is not paid / confirmed");
  }
  if (booking.status === BookingStatus.ATTENDED && booking.checkedInAt) {
    await syncUserAttendance(booking.userId);
    return { alreadyCheckedIn: true, booking, kind: "table" as const };
  }

  const updated = await prisma.$transaction(async (tx) => {
    const next = await tx.booking.update({
      where: { id: booking.id },
      data: {
        status: BookingStatus.ATTENDED,
        checkedInAt: new Date(),
      },
      include: {
        table: { include: { venue: true } },
        user: {
          select: { id: true, firstName: true, fullName: true, phone: true },
        },
        payment: true,
      },
    });

    await tx.tableMember.upsert({
      where: {
        tableId_userId: {
          tableId: booking.tableId,
          userId: booking.userId,
        },
      },
      create: {
        tableId: booking.tableId,
        userId: booking.userId,
        attended: true,
        attendedAt: new Date(),
      },
      update: {
        attended: true,
        attendedAt: new Date(),
      },
    });

    await syncUserAttendance(booking.userId, tx);
    return next;
  });

  emitDoorCheckedIn({
    bookingId: updated.id,
    tableId: updated.tableId,
    venueId: updated.table.venueId,
    userId: updated.userId,
    status: "ATTENDED",
  });

  return { alreadyCheckedIn: false, booking: updated, kind: "table" as const };
}

/**
 * Admin marks a confirmed guest as no-show after the night has started.
 * No automatic refund — paid seat was held. Late check-in can still recover.
 */
export async function markNoShowAsAdmin(bookingId: string): Promise<unknown> {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: { table: true, payment: true },
  });
  if (!booking) throw new AppError("Booking not found", 404);

  if (booking.status === BookingStatus.NO_SHOW) {
    return prisma.booking.findUniqueOrThrow({
      where: { id: bookingId },
      include: {
        table: { include: { venue: true } },
        payment: true,
        user: {
          select: { id: true, fullName: true, phone: true, email: true },
        },
      },
    });
  }

  if (booking.status !== BookingStatus.CONFIRMED) {
    throw new AppError("Only confirmed seats can be marked no-show", 409);
  }
  if (booking.table.startsAt > new Date()) {
    throw new AppError("Cannot mark no-show before the night starts", 409);
  }

  const updated = await prisma.booking.update({
    where: { id: bookingId },
    data: {
      status: BookingStatus.NO_SHOW,
      cancelReason: "NO_SHOW",
      cancelledAt: new Date(),
    },
    include: {
      table: { include: { venue: true } },
      payment: true,
      user: {
        select: { id: true, fullName: true, phone: true, email: true },
      },
    },
  });

  await refreshTableOpenStatus(booking.tableId);
  await syncUserAttendance(booking.userId);
  return updated;
}

async function syncUserAttendance(
  userId: string,
  db: Prisma.TransactionClient | typeof prisma = prisma,
) {
  const rows = await db.booking.findMany({
    where: {
      userId,
      status: { in: [BookingStatus.ATTENDED, BookingStatus.NO_SHOW] },
    },
    select: {
      status: true,
      tableId: true,
      table: { select: { startsAt: true } },
    },
  });
  const snapshot = attendanceSnapshot(
    rows.map((row) => ({
      status: row.status,
      tableId: row.tableId,
      startsAt: row.table.startsAt,
    })),
  );
  await db.user.update({
    where: { id: userId },
    data: snapshot,
  });
}
