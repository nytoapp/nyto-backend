import type { ChatChannelKind } from "@prisma/client";
import { prisma } from "../prisma";

/**
 * Server-side read positions, so unread badges agree on every device.
 * A cursor only ever moves forward: a slow phone reporting an older read
 * time never brings old messages back as unread.
 */
export async function markRead(
  userId: string,
  kind: ChatChannelKind,
  channelId: string,
  at: Date,
): Promise<void> {
  // Never record a read time in the future (a phone with a fast clock).
  const readAt = new Date(Math.min(at.getTime(), Date.now()));
  await prisma.$executeRaw`
    INSERT INTO "chat_read_cursors" ("userId", "kind", "channelId", "lastReadAt", "updatedAt")
    VALUES (${userId}, ${kind}::"ChatChannelKind", ${channelId}, ${readAt}, NOW())
    ON CONFLICT ("userId", "kind", "channelId") DO UPDATE
      SET "lastReadAt" = GREATEST("chat_read_cursors"."lastReadAt", EXCLUDED."lastReadAt"),
          "updatedAt"  = NOW()`;
}

export async function readCursors(
  userId: string,
  kind: ChatChannelKind,
  channelIds: string[],
): Promise<Map<string, Date>> {
  if (channelIds.length === 0) return new Map();
  const rows = await prisma.chatReadCursor.findMany({
    where: { userId, kind, channelId: { in: channelIds } },
    select: { channelId: true, lastReadAt: true },
  });
  return new Map(rows.map((r) => [r.channelId, r.lastReadAt]));
}

const NEVER = new Date(0);

/**
 * Messages from others after the member's cursor, per channel, in one query
 * per kind. Channels with nothing unread are absent from the map.
 */
export async function unreadCounts(
  userId: string,
  kind: ChatChannelKind,
  channelIds: string[],
): Promise<Map<string, number>> {
  if (channelIds.length === 0) return new Map();
  const cursors = await readCursors(userId, kind, channelIds);
  const after = (id: string) => ({ gt: cursors.get(id) ?? NEVER });
  const notMine = { not: userId };

  let rows: Array<{ channelId: string; count: number }>;
  switch (kind) {
    case "TABLE":
      rows = (
        await prisma.chatMessage.groupBy({
          by: ["tableId"],
          where: {
            senderId: notMine,
            OR: channelIds.map((id) => ({ tableId: id, createdAt: after(id) })),
          },
          _count: { _all: true },
        })
      ).map((r) => ({ channelId: r.tableId, count: r._count._all }));
      break;
    case "MEETUP":
      rows = (
        await prisma.meetupMessage.groupBy({
          by: ["meetupId"],
          where: {
            senderId: notMine,
            OR: channelIds.map((id) => ({ meetupId: id, createdAt: after(id) })),
          },
          _count: { _all: true },
        })
      ).map((r) => ({ channelId: r.meetupId, count: r._count._all }));
      break;
    case "DIRECT":
      rows = (
        await prisma.directMessage.groupBy({
          by: ["threadId"],
          where: {
            senderId: notMine,
            OR: channelIds.map((id) => ({ threadId: id, createdAt: after(id) })),
          },
          _count: { _all: true },
        })
      ).map((r) => ({ channelId: r.threadId, count: r._count._all }));
      break;
  }
  return new Map(rows.map((r) => [r.channelId, r.count]));
}
