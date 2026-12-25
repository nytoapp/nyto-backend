import { kmBetweenAreas } from "../hyderabadAreas";
import { prisma } from "../prisma";
import { AppError } from "../../middleware/errorHandler";
import { categoryFrom } from "../explore/repository";
import type { PlanCategory } from "../explore/types";
import { getTableChatWindow, publicUserBrief, type TableChatWindow } from "../tableChat";
import {
  meetupChatWindow,
  passFor,
  requireGroupMember,
  seatsByMember,
  type GroupKind,
  type GroupPass,
  type GroupRef,
} from "./groupChannels";
import { memberCard, memberCardSelect, type MemberCard } from "./memberCard";
import { unreadCounts } from "./readCursors";
import { hiStateFor, type HiState } from "./sayHi";

/** One row in the Chats → Groups list. */
export type GroupSummary = {
  kind: GroupKind;
  id: string;
  title: string;
  category: PlanCategory;
  coverImageUrl: string | null;
  /** "Ameerpet · Social Supper" style line under the title. */
  place: string;
  startsAt: string;
  memberCount: number;
  capacity: number;
  chat: TableChatWindow;
  lastMessage: {
    body: string;
    createdAt: string;
    senderName: string;
    mine: boolean;
  } | null;
  unreadCount: number;
  /** Sort key: last activity, or the plan time when nothing was said. */
  activityAt: string;
};

const lastMessageInclude = {
  orderBy: { createdAt: "desc" as const },
  take: 1,
  include: { sender: { select: { id: true, firstName: true, fullName: true } } },
};

function summarizeLast(
  last: {
    body: string;
    createdAt: Date;
    sender: { id: string; firstName: string | null; fullName: string };
  } | undefined,
  me: string,
): GroupSummary["lastMessage"] {
  if (!last) return null;
  return {
    body: last.body,
    createdAt: last.createdAt.toISOString(),
    senderName: publicUserBrief(last.sender).firstName,
    mine: last.sender.id === me,
  };
}

/**
 * Every group chat the member belongs to, tables and meetups together.
 * Open chats first (newest activity on top), closed ones after.
 */
export async function listGroupsFor(me: string): Promise<GroupSummary[]> {
  const [memberships, registrations, hosted] = await Promise.all([
    prisma.tableMember.findMany({
      where: { userId: me },
      select: {
        table: {
          select: {
            id: true,
            title: true,
            coverImageUrl: true,
            startsAt: true,
            status: true,
            capacity: true,
            vibeCopy: true,
            venue: { select: { name: true, area: true, coverImageUrl: true } },
            messages: lastMessageInclude,
            _count: { select: { members: true } },
          },
        },
      },
    }),
    prisma.meetupRegistration.findMany({
      where: { userId: me, status: { in: ["CONFIRMED", "ATTENDED"] } },
      select: { meetupId: true },
    }),
    prisma.meetup.findMany({
      where: { hostUserId: me, status: { in: ["PUBLISHED", "COMPLETED", "CANCELLED"] } },
      select: { id: true },
    }),
  ]);

  const meetupIds = [...new Set([...registrations.map((r) => r.meetupId), ...hosted.map((h) => h.id)])];
  const meetups = meetupIds.length
    ? await prisma.meetup.findMany({
        where: { id: { in: meetupIds } },
        select: {
          id: true,
          title: true,
          category: true,
          coverImageUrl: true,
          startsAt: true,
          endsAt: true,
          status: true,
          capacity: true,
          hostUserId: true,
          publicLocation: true,
          venue: { select: { name: true, area: true, coverImageUrl: true } },
          messages: lastMessageInclude,
          // Seats, not bookings: a Duo booking brings two people.
          registrations: { where: { status: { in: ["CONFIRMED", "ATTENDED"] } }, select: { seats: true } },
        },
      })
    : [];

  const [tableUnread, meetupUnread] = await Promise.all([
    unreadCounts(me, "TABLE", memberships.map((m) => m.table.id)),
    unreadCounts(me, "MEETUP", meetups.map((m) => m.id)),
  ]);

  const rows: GroupSummary[] = [
    ...memberships.map(({ table: t }): GroupSummary => {
      const last = summarizeLast(t.messages[0], me);
      return {
        kind: "TABLE",
        id: t.id,
        title: t.title ?? t.venue.name,
        category: "dining",
        coverImageUrl: t.coverImageUrl ?? t.venue.coverImageUrl,
        place: [t.venue.area, t.title ? t.venue.name : null].filter(Boolean).join(" · "),
        startsAt: t.startsAt.toISOString(),
        memberCount: t._count.members,
        capacity: t.capacity,
        chat: getTableChatWindow(t),
        lastMessage: last,
        unreadCount: tableUnread.get(t.id) ?? 0,
        activityAt: last?.createdAt ?? t.startsAt.toISOString(),
      };
    }),
    ...meetups.map((m): GroupSummary => {
      const last = summarizeLast(m.messages[0], me);
      return {
        kind: "MEETUP",
        id: m.id,
        title: m.title,
        category: categoryFrom(m.category, m.title),
        coverImageUrl: m.coverImageUrl ?? m.venue?.coverImageUrl ?? null,
        place: m.venue ? [m.venue.area, m.venue.name].filter(Boolean).join(" · ") : m.publicLocation,
        startsAt: m.startsAt.toISOString(),
        // People in the chat, the host included: the same count the chat header shows.
        memberCount: m.registrations.reduce((n, r) => n + r.seats, 0) + (m.hostUserId ? 1 : 0),
        capacity: m.capacity,
        chat: meetupChatWindow(m),
        lastMessage: last,
        unreadCount: meetupUnread.get(m.id) ?? 0,
        activityAt: last?.createdAt ?? m.startsAt.toISOString(),
      };
    }),
  ];

  return rows.sort((a, b) => {
    const aOpen = a.chat.canSend ? 0 : 1;
    const bOpen = b.chat.canSend ? 0 : 1;
    if (aOpen !== bOpen) return aOpen - bOpen;
    return b.activityAt.localeCompare(a.activityAt);
  });
}

// ── One group ──────────────────────────────────────────────────────────────

export type RosterMember = MemberCard & {
  isYou: boolean;
  isHost: boolean;
  /** Friends this member booked for, who have no profile here. */
  guests: number;
  hi: HiState;
  /** The private chat, once there is one to open. */
  threadId: string | null;
  /** Rough km from their home area to the plan's area; null when unknown. */
  kmAway: number | null;
};

export type GroupDetail = {
  summary: Pick<
    GroupSummary,
    "kind" | "id" | "title" | "category" | "coverImageUrl" | "place" | "startsAt" | "capacity" | "chat"
  >;
  pass: GroupPass | null;
  roster: RosterMember[];
  /** Seats nobody has taken yet; zero for a private squad. */
  openSpots: number;
  /** A squad closed the rest of the table: no strangers will join. */
  isPrivate: boolean;
  icebreaker: string;
  match: { line: string; interests: Array<{ label: string; count: number }> } | null;
};

const DEFAULT_ICEBREAKERS: Record<PlanCategory, string[]> = {
  dining: [
    "What's one dish you'd cross the city for?",
    "Best meal you've had this year, and who were you with?",
    "Street food or fine dining, and defend it.",
  ],
  art: [
    "What did you last make with your hands?",
    "A painting, song or building that stopped you in your tracks?",
    "Messy and free, or neat and careful: how do you create?",
  ],
  sports: [
    "Which game do you play just for fun?",
    "Early-morning or after-work player?",
    "The sports moment you still talk about?",
  ],
  movies: [
    "A film you could watch on repeat?",
    "Popcorn: salted, caramel, or both?",
    "Last movie that genuinely surprised you?",
  ],
  games: [
    "Are you the rule-reader or the rule-bender?",
    "A game that ended a friendship (briefly)?",
    "Strategy or pure luck?",
  ],
  music: [
    "First concert you ever went to?",
    "The song you'd play to win the room over?",
    "Live music: front row or back with a drink?",
  ],
  work: [
    "What are you building right now?",
    "Best advice you got this year?",
    "The tool you couldn't work without?",
  ],
};

/** A steady pick that changes day to day, not on every refresh. */
function pickForToday<T>(items: readonly T[], seed: string, now: Date): T {
  const day = Math.floor(now.getTime() / 86_400_000);
  let hash = day;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return items[Math.abs(hash) % items.length]!;
}

const INTEREST_WORDS: Record<string, string> = { tea_coffee: "tea & coffee", diy: "DIY", ai: "AI" };

/** How an interest id reads in a sentence: "fine_dining" → "fine dining". */
export function interestLabel(raw: string): string {
  const key = raw.trim().toLowerCase();
  return INTEREST_WORDS[key] ?? key.replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

/** Interests shared by two or more members, most shared first. */
export function sharedInterests(
  members: Array<{ interests: string[] }>,
  limit = 3,
): Array<{ label: string; count: number }> {
  const counts = new Map<string, { label: string; count: number }>();
  for (const m of members) {
    const seen = new Set<string>();
    for (const raw of m.interests) {
      const label = raw.trim();
      const key = label.toLowerCase();
      if (!label || seen.has(key)) continue;
      seen.add(key);
      const hit = counts.get(key);
      if (hit) hit.count += 1;
      else counts.set(key, { label: interestLabel(label), count: 1 });
    }
  }
  return [...counts.values()]
    .filter((c) => c.count >= 2)
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, limit);
}

export function matchLine(top: { label: string; count: number }, total: number): string {
  return top.count === total
    ? total === 2
      ? `You’re both into ${top.label}`
      : `All ${total} of you are into ${top.label}`
    : `${top.count} of you are into ${top.label}`;
}

export async function groupDetail(ref: GroupRef, me: string, now = new Date()): Promise<GroupDetail> {
  await requireGroupMember(ref, me);

  type Base = {
    summary: GroupDetail["summary"];
    memberIds: string[];
    hostId: string | null;
    icebreakers: string[];
    /** The plan's area, for how far each member travels. */
    area: string | null;
  };

  let base: Base;
  if (ref.kind === "TABLE") {
    const t = await prisma.supperTable.findUnique({
      where: { id: ref.id },
      select: {
        id: true,
        title: true,
        coverImageUrl: true,
        startsAt: true,
        status: true,
        capacity: true,
        icebreakers: true,
        venue: { select: { name: true, area: true, coverImageUrl: true } },
        members: { orderBy: { createdAt: "asc" }, select: { userId: true } },
      },
    });
    if (!t) throw new AppError("Chat not found", 404);
    base = {
      summary: {
        kind: "TABLE",
        id: t.id,
        title: t.title ?? t.venue.name,
        category: "dining",
        coverImageUrl: t.coverImageUrl ?? t.venue.coverImageUrl,
        place: [t.venue.area, t.title ? t.venue.name : null].filter(Boolean).join(" · "),
        startsAt: t.startsAt.toISOString(),
        capacity: t.capacity,
        chat: getTableChatWindow(t, now),
      },
      memberIds: t.members.map((m) => m.userId),
      hostId: null,
      icebreakers: t.icebreakers,
      area: t.venue.area,
    };
  } else {
    const m = await prisma.meetup.findUnique({
      where: { id: ref.id },
      select: {
        id: true,
        title: true,
        category: true,
        coverImageUrl: true,
        startsAt: true,
        endsAt: true,
        status: true,
        capacity: true,
        publicLocation: true,
        area: true,
        hostUserId: true,
        venue: { select: { name: true, area: true, coverImageUrl: true } },
        registrations: {
          where: { status: { in: ["CONFIRMED", "ATTENDED"] } },
          orderBy: { createdAt: "asc" },
          select: { userId: true },
        },
      },
    });
    if (!m) throw new AppError("Chat not found", 404);
    const ids = m.registrations.map((r) => r.userId);
    if (m.hostUserId && !ids.includes(m.hostUserId)) ids.unshift(m.hostUserId);
    base = {
      summary: {
        kind: "MEETUP",
        id: m.id,
        title: m.title,
        category: categoryFrom(m.category, m.title),
        coverImageUrl: m.coverImageUrl ?? m.venue?.coverImageUrl ?? null,
        place: m.venue ? [m.venue.area, m.venue.name].filter(Boolean).join(" · ") : m.publicLocation,
        startsAt: m.startsAt.toISOString(),
        capacity: m.capacity,
        chat: meetupChatWindow(m, now),
      },
      memberIds: ids,
      hostId: m.hostUserId,
      icebreakers: [],
      area: m.area ?? m.venue?.area ?? null,
    };
  }

  const others = base.memberIds.filter((id) => id !== me);
  const [users, seats, pass, threads, blocks] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: base.memberIds } },
      select: { ...memberCardSelect, interests: true },
    }),
    seatsByMember(ref),
    passFor(ref, me),
    prisma.directThread.findMany({
      where: {
        OR: [
          { userLowId: me, userHighId: { in: others } },
          { userHighId: me, userLowId: { in: others } },
        ],
      },
      select: { id: true, userLowId: true, userHighId: true, status: true, initiatedById: true },
    }),
    prisma.userBlock.findMany({
      where: { OR: [{ blockerId: me }, { blockedId: me }] },
      select: { blockerId: true, blockedId: true },
    }),
  ]);

  const blocked = new Set(blocks.map((b) => (b.blockerId === me ? b.blockedId : b.blockerId)));
  const threadWith = new Map(
    threads.map((t) => [t.userLowId === me ? t.userHighId : t.userLowId, t]),
  );
  const byId = new Map(users.map((u) => [u.id, u]));

  const roster: RosterMember[] = base.memberIds
    .filter((id) => !blocked.has(id) && byId.has(id))
    .map((id) => {
      const thread = threadWith.get(id);
      const hi = id === me ? "none" : hiStateFor(thread, me);
      const card = memberCard(byId.get(id)!, now);
      return {
        ...card,
        kmAway: kmBetweenAreas(card.from, base.area),
        isYou: id === me,
        isHost: id === base.hostId,
        guests: Math.max((seats.seats.get(id) ?? 1) - 1, 0),
        hi,
        threadId: hi === "connected" || hi === "received" ? (thread?.id ?? null) : null,
      };
    })
    // Host first, then you, then everyone else in the order they joined.
    .sort((a, b) => Number(b.isHost) - Number(a.isHost) || Number(b.isYou) - Number(a.isYou));

  let taken = 0;
  for (const n of seats.seats.values()) taken += n;
  // A host who did not register holds no seat.
  const openSpots = Math.max(base.summary.capacity - taken - seats.lockedSeats, 0);

  const shared = sharedInterests(users);
  const ideas = base.icebreakers.length > 0 ? base.icebreakers : DEFAULT_ICEBREAKERS[base.summary.category];

  return {
    summary: base.summary,
    pass,
    roster,
    openSpots,
    isPrivate: seats.lockedSeats > 0,
    icebreaker: pickForToday(ideas, ref.id, now),
    match: shared[0] ? { line: matchLine(shared[0], users.length), interests: shared } : null,
  };
}
