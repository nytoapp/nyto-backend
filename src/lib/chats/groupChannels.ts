import {
  BookingStatus,
  MeetupRegistrationStatus,
  type ChatChannelKind,
} from "@prisma/client";
import { prisma } from "../prisma";
import { AppError } from "../../middleware/errorHandler";
import { getChatIo } from "../../realtime/chatSocket";
import { seatsHeldBy } from "../bookingSeats";
import {
  computeChatWindow,
  getTableChatWindow,
  publicUserBrief,
  type TableChatWindow,
} from "../tableChat";

/**
 * One interface over the two kinds of group chat. Tables keep their messages
 * in chat_messages and members in table_members; meetups keep theirs in
 * meetup_messages and confirmed registrations. Everything the Chats screen
 * needs goes through here, so a third kind means one more branch in each
 * function instead of a second set of routes.
 */
export type GroupKind = Extract<ChatChannelKind, "TABLE" | "MEETUP">;
export type GroupRef = { kind: GroupKind; id: string };

export const GROUP_KINDS: readonly GroupKind[] = ["TABLE", "MEETUP"];

export function parseGroupKind(raw: string): GroupKind {
  const kind = raw.toUpperCase();
  if (kind === "TABLE" || kind === "MEETUP") return kind;
  throw new AppError("Unknown chat", 404);
}

/** Socket.IO room carrying a group's live messages. */
export function groupRoom(ref: GroupRef): string {
  return `${ref.kind === "TABLE" ? "table" : "meetup"}:${ref.id}`;
}

const SEATED_REGISTRATION: MeetupRegistrationStatus[] = [
  MeetupRegistrationStatus.CONFIRMED,
  MeetupRegistrationStatus.ATTENDED,
];
const SEATED_BOOKING: BookingStatus[] = [BookingStatus.CONFIRMED, BookingStatus.ATTENDED];

const senderSelect = { id: true, firstName: true, fullName: true } as const;

export type GroupMessage = {
  id: string;
  body: string;
  clientMessageId: string | null;
  createdAt: string;
  sender: ReturnType<typeof publicUserBrief>;
};

function toGroupMessage(row: {
  id: string;
  body: string;
  clientMessageId: string | null;
  createdAt: Date;
  sender: { id: string; firstName: string | null; fullName: string };
}): GroupMessage {
  return {
    id: row.id,
    body: row.body,
    clientMessageId: row.clientMessageId,
    createdAt: row.createdAt.toISOString(),
    sender: publicUserBrief(row.sender),
  };
}

// ── Membership ─────────────────────────────────────────────────────────────

/** True when [userId] may read and (window permitting) write in the group. */
export async function isGroupMember(ref: GroupRef, userId: string): Promise<boolean> {
  if (ref.kind === "TABLE") {
    const row = await prisma.tableMember.findUnique({
      where: { tableId_userId: { tableId: ref.id, userId } },
      select: { id: true },
    });
    return row !== null;
  }
  const meetup = await prisma.meetup.findUnique({
    where: { id: ref.id },
    select: {
      hostUserId: true,
      registrations: {
        where: { userId, status: { in: SEATED_REGISTRATION } },
        select: { id: true },
        take: 1,
      },
    },
  });
  if (!meetup) return false;
  return meetup.hostUserId === userId || meetup.registrations.length > 0;
}

export async function requireGroupMember(ref: GroupRef, userId: string) {
  if (!(await isGroupMember(ref, userId))) {
    throw new AppError("Join this plan to open its chat", 403);
  }
}

/** User ids seated in the group (host included for meetups). */
export async function groupMemberIds(ref: GroupRef): Promise<string[]> {
  if (ref.kind === "TABLE") {
    const rows = await prisma.tableMember.findMany({
      where: { tableId: ref.id },
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }
  const meetup = await prisma.meetup.findUnique({
    where: { id: ref.id },
    select: {
      hostUserId: true,
      registrations: {
        where: { status: { in: SEATED_REGISTRATION } },
        select: { userId: true },
      },
    },
  });
  if (!meetup) return [];
  const ids = new Set(meetup.registrations.map((r) => r.userId));
  if (meetup.hostUserId) ids.add(meetup.hostUserId);
  return [...ids];
}

// ── Window ─────────────────────────────────────────────────────────────────

export async function groupWindow(ref: GroupRef): Promise<TableChatWindow> {
  if (ref.kind === "TABLE") {
    const table = await prisma.supperTable.findUnique({
      where: { id: ref.id },
      select: { startsAt: true, status: true },
    });
    if (!table) throw new AppError("Chat not found", 404);
    return getTableChatWindow(table);
  }
  const meetup = await prisma.meetup.findUnique({
    where: { id: ref.id },
    select: { startsAt: true, endsAt: true, status: true },
  });
  if (!meetup) throw new AppError("Chat not found", 404);
  return meetupChatWindow(meetup);
}

export function meetupChatWindow(
  meetup: { startsAt: Date; endsAt: Date | null; status: string },
  now = new Date(),
): TableChatWindow {
  return computeChatWindow(
    {
      startsAt: meetup.startsAt,
      endsAt: meetup.endsAt,
      cancelled: meetup.status === "CANCELLED",
    },
    now,
  );
}

// ── Messages ───────────────────────────────────────────────────────────────

export const MESSAGE_PAGE_MAX = 100;

/** Newest page first from the database, returned oldest → newest. */
export async function listGroupMessages(
  ref: GroupRef,
  opts: { cursor?: string; limit: number },
): Promise<{ messages: GroupMessage[]; nextCursor: string | null }> {
  const take = Math.min(Math.max(opts.limit, 1), MESSAGE_PAGE_MAX) + 1;
  const cursor = opts.cursor ? { id: opts.cursor } : undefined;
  const skip = opts.cursor ? 1 : 0;
  const orderBy = [{ createdAt: "desc" as const }, { id: "desc" as const }];
  const rows =
    ref.kind === "TABLE"
      ? await prisma.chatMessage.findMany({
          where: { tableId: ref.id },
          orderBy,
          take,
          cursor,
          skip,
          include: { sender: { select: senderSelect } },
        })
      : await prisma.meetupMessage.findMany({
          where: { meetupId: ref.id },
          orderBy,
          take,
          cursor,
          skip,
          include: { sender: { select: senderSelect } },
        });

  const hasMore = rows.length === take;
  const kept = hasMore ? rows.slice(0, take - 1) : rows;
  return {
    messages: kept.map(toGroupMessage).reverse(),
    nextCursor: hasMore ? (kept[kept.length - 1]?.id ?? null) : null,
  };
}

/**
 * Posts one message. Idempotent on [clientMessageId]: a retry after a lost
 * response returns the first copy instead of posting twice.
 */
export async function sendGroupMessage(
  ref: GroupRef,
  senderId: string,
  input: { body: string; clientMessageId?: string },
): Promise<{ message: GroupMessage; duplicate: boolean }> {
  await requireGroupMember(ref, senderId);
  const window = await groupWindow(ref);
  if (!window.canSend) {
    throw new AppError(
      "This chat has closed. You can still message people you've connected with.",
      403,
    );
  }

  const clientMessageId = input.clientMessageId;
  if (clientMessageId) {
    const existing =
      ref.kind === "TABLE"
        ? await prisma.chatMessage.findFirst({
            where: { tableId: ref.id, clientMessageId, senderId },
            include: { sender: { select: senderSelect } },
          })
        : await prisma.meetupMessage.findFirst({
            where: { meetupId: ref.id, clientMessageId, senderId },
            include: { sender: { select: senderSelect } },
          });
    if (existing) return { message: toGroupMessage(existing), duplicate: true };
  }

  const created =
    ref.kind === "TABLE"
      ? await prisma.chatMessage.create({
          data: { tableId: ref.id, senderId, body: input.body, clientMessageId },
          include: { sender: { select: senderSelect } },
        })
      : await prisma.meetupMessage.create({
          data: { meetupId: ref.id, senderId, body: input.body, clientMessageId },
          include: { sender: { select: senderSelect } },
        });

  const message = toGroupMessage(created);
  getChatIo()
    ?.to(groupRoom(ref))
    .emit("message.created", {
      eventId: created.id,
      eventType: "message.created",
      conversationId: ref.id,
      channel: ref,
      messageId: created.id,
      serverTimestamp: message.createdAt,
      payload: { message: { ...message, tableId: ref.id } },
    });
  return { message, duplicate: false };
}

// ── Seats & passes ─────────────────────────────────────────────────────────

/** Seats each member holds (themselves + friends they booked for). */
export async function seatsByMember(ref: GroupRef): Promise<{
  seats: Map<string, number>;
  /** Seats closed off by a private squad: nobody else will join. */
  lockedSeats: number;
}> {
  const seats = new Map<string, number>();
  let lockedSeats = 0;
  if (ref.kind === "TABLE") {
    const rows = await prisma.booking.findMany({
      where: { tableId: ref.id, status: { in: SEATED_BOOKING } },
      select: { userId: true, seatsBooked: true, lockedSeats: true },
    });
    for (const r of rows) {
      seats.set(r.userId, (seats.get(r.userId) ?? 0) + r.seatsBooked);
      lockedSeats += seatsHeldBy(r) - r.seatsBooked;
    }
  } else {
    const rows = await prisma.meetupRegistration.findMany({
      where: { meetupId: ref.id, status: { in: SEATED_REGISTRATION } },
      select: { userId: true, seats: true },
    });
    for (const r of rows) seats.set(r.userId, r.seats);
  }
  return { seats, lockedSeats };
}

export type GroupPass = {
  code: string;
  seats: number;
  checkedIn: boolean;
};

/** The member's own entry pass for this plan, if one has been issued. */
export async function passFor(ref: GroupRef, userId: string): Promise<GroupPass | null> {
  if (ref.kind === "TABLE") {
    const booking = await prisma.booking.findFirst({
      where: { tableId: ref.id, userId, status: { in: SEATED_BOOKING } },
      orderBy: { createdAt: "desc" },
      select: { checkInCode: true, seatsBooked: true, checkedInAt: true },
    });
    return booking?.checkInCode
      ? {
          code: booking.checkInCode,
          seats: booking.seatsBooked,
          checkedIn: booking.checkedInAt !== null,
        }
      : null;
  }
  const reg = await prisma.meetupRegistration.findUnique({
    where: { meetupId_userId: { meetupId: ref.id, userId } },
    select: { checkInCode: true, seats: true, checkedInAt: true, status: true },
  });
  return reg?.checkInCode && SEATED_REGISTRATION.includes(reg.status)
    ? { code: reg.checkInCode, seats: reg.seats, checkedIn: reg.checkedInAt !== null }
    : null;
}
