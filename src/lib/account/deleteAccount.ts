import {
  BookingStatus,
  MeetupRegistrationStatus,
  MeetupStatus,
} from "@prisma/client";
import { AppError } from "../../middleware/errorHandler";
import { prisma } from "../prisma";

/** Shown in place of a deleted member's name on old bookings and plans. */
export const DELETED_MEMBER_NAME = "Deleted member";

/**
 * Delete a member's account.
 *
 * Personal data, private chats and sign-in identities are removed and every
 * session ends. Bookings, registrations and payments are kept, anonymised:
 * they are the money ledger (refunds, tax, disputes) and other members'
 * history. The phone number or email is released, so the person can sign up
 * again later as a new member.
 *
 * Refused while the member still has something live that other people rely
 * on: an upcoming pass (cancel it first, under the refund policy), a plan
 * they're hosting, or a club they run.
 */
export async function deleteAccount(userId: string, now = new Date()): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { deletedAt: true } });
    if (!user || user.deletedAt) throw new AppError("Account not found", 404);

    const [upcomingBookings, upcomingPasses, hostedPlans, clubs] = await Promise.all([
      tx.booking.count({
        where: {
          userId,
          status: { in: [BookingStatus.PENDING_PAYMENT, BookingStatus.CONFIRMED] },
          table: { startsAt: { gt: now } },
        },
      }),
      tx.meetupRegistration.count({
        where: {
          userId,
          status: { in: [MeetupRegistrationStatus.PENDING_PAYMENT, MeetupRegistrationStatus.CONFIRMED] },
          meetup: { startsAt: { gt: now } },
        },
      }),
      tx.meetup.count({
        where: { hostUserId: userId, status: MeetupStatus.PUBLISHED, startsAt: { gt: now } },
      }),
      tx.meetupGroup.count({ where: { ownerUserId: userId, isActive: true } }),
    ]);
    if (upcomingBookings + upcomingPasses > 0) {
      throw new AppError("Cancel your upcoming passes in Passes before deleting your account.", 409);
    }
    if (hostedPlans > 0) {
      throw new AppError("Cancel the plans you're hosting before deleting your account.", 409);
    }
    if (clubs > 0) {
      throw new AppError("You run a club. Message NYTO to hand it over before deleting your account.", 409);
    }

    // Private and social data goes.
    await tx.connectionSignal.deleteMany({ where: { OR: [{ fromUserId: userId }, { toUserId: userId }] } });
    await tx.directMessage.deleteMany({ where: { senderId: userId } });
    await tx.directThread.deleteMany({ where: { OR: [{ userLowId: userId }, { userHighId: userId }] } });
    await tx.userBlock.deleteMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] } });
    await tx.chatMessage.deleteMany({ where: { senderId: userId } });
    await tx.meetupMessage.deleteMany({ where: { senderId: userId } });
    await tx.chatReadCursor.deleteMany({ where: { userId } });
    await tx.tableMember.deleteMany({ where: { userId } });
    await tx.bookingGroupMember.deleteMany({ where: { userId } });
    await tx.meetupGroupMember.deleteMany({ where: { userId } });
    await tx.compatibilityProfile.deleteMany({ where: { userId } });
    await tx.identityVerification.deleteMany({ where: { userId } });
    await tx.hostApplication.deleteMany({ where: { userId } });
    await tx.userBadge.deleteMany({ where: { userId } });
    await tx.venueStaff.deleteMany({ where: { userId } });
    await tx.authSession.deleteMany({ where: { userId } });

    // The row stays so bookings and payments keep their owner; everything
    // that identifies the person is cleared.
    await tx.user.update({
      where: { id: userId },
      data: {
        deletedAt: now,
        phone: null,
        email: null,
        googleId: null,
        appleId: null,
        facebookId: null,
        firstName: null,
        fullName: DELETED_MEMBER_NAME,
        dateOfBirth: null,
        gender: null,
        socialEnergy: null,
        conversationStyle: null,
        tableOneLiner: null,
        datingIntent: null,
        interests: [],
        intents: [],
      },
    });
  });
}
