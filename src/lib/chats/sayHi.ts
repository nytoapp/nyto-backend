import { Prisma, type ChatChannelKind, type DirectThreadStatus } from "@prisma/client";
import { prisma } from "../prisma";
import { AppError } from "../../middleware/errorHandler";
import { isBlockedEitherWay, pairUserIds } from "../directChat";
import { groupMemberIds, type GroupRef } from "./groupChannels";

/**
 * "Say hi": the only way to start a private chat. Consent-first rules:
 *
 *  - Allowed between two people confirmed on the same plan (before, during or
 *    after it), never with strangers and never across a block.
 *  - The hello is one short note. Nothing more can be sent until the other
 *    person accepts.
 *  - Ignoring is silent. The sender keeps seeing "Hi sent" and cannot send
 *    another hello, so ignoring never invites a second attempt.
 *  - If both say hi to each other, the chat opens for both (mutual).
 */
export type HiState = "none" | "sent" | "received" | "connected";

type ThreadLike = {
  status: DirectThreadStatus;
  initiatedById: string;
};

/** How a thread looks from [me]'s side. A declined hello still reads "sent". */
export function hiStateFor(thread: ThreadLike | null | undefined, me: string): HiState {
  if (!thread) return "none";
  if (thread.status === "ACTIVE") return "connected";
  const mine = thread.initiatedById === me;
  if (thread.status === "PENDING") return mine ? "sent" : "received";
  // DECLINED: invisible to the sender; the decliner can start over.
  return mine ? "sent" : "none";
}

export type HiDecision =
  /** Create a new pending thread with the note as its first message. */
  | { kind: "create" }
  /** They already said hi (or I ignored theirs): open the chat for both. */
  | { kind: "activate"; postNote: boolean }
  /** I declined their hello before; my hello now starts a fresh request. */
  | { kind: "restart" }
  /** Nothing changes: already sent, already ignored, or already connected. */
  | { kind: "noop" };

export function decideSayHi(thread: ThreadLike | null, me: string): HiDecision {
  if (!thread) return { kind: "create" };
  switch (thread.status) {
    case "ACTIVE":
      return { kind: "noop" };
    case "PENDING":
      return thread.initiatedById === me
        ? { kind: "noop" }
        : { kind: "activate", postNote: true };
    case "DECLINED":
      return thread.initiatedById === me ? { kind: "noop" } : { kind: "restart" };
  }
}

export const HELLO_NOTE_MAX = 280;
const DEFAULT_NOTE = "👋 Hi!";

/** Plans [a] and [b] are both confirmed on, most recent first. */
export async function sharedPlans(a: string, b: string): Promise<GroupRef[]> {
  const [tables, meetups] = await Promise.all([
    prisma.tableMember.findMany({
      where: {
        userId: a,
        table: { status: { not: "CANCELLED" }, members: { some: { userId: b } } },
      },
      select: { tableId: true, table: { select: { startsAt: true } } },
    }),
    prisma.meetupRegistration.findMany({
      where: {
        userId: a,
        status: { in: ["CONFIRMED", "ATTENDED"] },
        meetup: {
          status: { not: "CANCELLED" },
          registrations: {
            some: { userId: b, status: { in: ["CONFIRMED", "ATTENDED"] } },
          },
        },
      },
      select: { meetupId: true, meetup: { select: { startsAt: true } } },
    }),
  ]);
  return [
    ...tables.map((t) => ({ ref: { kind: "TABLE" as const, id: t.tableId }, at: t.table.startsAt })),
    ...meetups.map((m) => ({ ref: { kind: "MEETUP" as const, id: m.meetupId }, at: m.meetup.startsAt })),
  ]
    .sort((x, y) => y.at.getTime() - x.at.getTime())
    .map((x) => x.ref);
}

/**
 * The plan a hello comes from. With [origin] both must be seated in it;
 * without one (older apps), any plan they share will do.
 */
async function resolveOrigin(
  me: string,
  peer: string,
  origin: GroupRef | undefined,
): Promise<GroupRef> {
  if (origin) {
    const ids = await groupMemberIds(origin);
    if (ids.includes(me) && ids.includes(peer)) return origin;
  } else {
    const shared = await sharedPlans(me, peer);
    if (shared[0]) return shared[0];
  }
  throw new AppError("You can say hi to people on the same plan as you", 403);
}

const threadInclude = {
  userLow: { select: { id: true, firstName: true, fullName: true } },
  userHigh: { select: { id: true, firstName: true, fullName: true } },
  messages: {
    take: 1,
    orderBy: { createdAt: "desc" as const },
    include: { sender: { select: { id: true, firstName: true, fullName: true } } },
  },
} satisfies Prisma.DirectThreadInclude;

export type HiThread = Prisma.DirectThreadGetPayload<{ include: typeof threadInclude }>;

export async function sayHi(input: {
  me: string;
  peer: string;
  note?: string;
  origin?: GroupRef;
}): Promise<{ thread: HiThread; state: HiState; changed: boolean }> {
  const { me, peer } = input;
  if (me === peer) throw new AppError("You can't message yourself", 400);
  if (await isBlockedEitherWay(me, peer)) {
    throw new AppError("You can't message this person", 403);
  }
  const origin = await resolveOrigin(me, peer, input.origin);
  const note = input.note?.replace(/\s+/g, " ").trim().slice(0, HELLO_NOTE_MAX) || DEFAULT_NOTE;
  const pair = pairUserIds(me, peer);

  // The pair is unique, so two simultaneous hellos race on create; the loser
  // retries once and then sees the winner's thread (and goes mutual).
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const existing = await tx.directThread.findUnique({
          where: { userLowId_userHighId: pair },
          select: { id: true, status: true, initiatedById: true },
        });
        const decision = decideSayHi(existing, me);
        const originData = { originKind: origin.kind as ChatChannelKind, originId: origin.id };

        let threadId: string;
        let postNote = false;
        switch (decision.kind) {
          case "noop":
            threadId = existing!.id;
            break;
          case "create": {
            const created = await tx.directThread.create({
              data: { ...pair, initiatedById: me, status: "PENDING", ...originData },
              select: { id: true },
            });
            threadId = created.id;
            postNote = true;
            break;
          }
          case "restart":
            threadId = existing!.id;
            await tx.directThread.update({
              where: { id: threadId },
              data: { status: "PENDING", initiatedById: me, ...originData },
            });
            postNote = true;
            break;
          case "activate":
            threadId = existing!.id;
            await tx.directThread.update({
              where: { id: threadId },
              data: { status: "ACTIVE" },
            });
            postNote = decision.postNote;
            break;
        }
        if (postNote) {
          await tx.directMessage.create({
            data: { threadId, senderId: me, body: note },
          });
        }
        const thread = await tx.directThread.findUniqueOrThrow({
          where: { id: threadId },
          include: threadInclude,
        });
        return {
          thread,
          state: hiStateFor(thread, me),
          changed: decision.kind !== "noop",
        };
      });
    } catch (err) {
      const raced =
        err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
      if (!raced || attempt > 0) throw err;
    }
  }
}
