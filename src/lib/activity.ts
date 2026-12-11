import { DirectThreadStatus, MeetupRegistrationStatus, MeetupStatus } from "@prisma/client";
import { listPasses } from "./passes";
import { prisma } from "./prisma";

/**
 * The bell on Explore. Built from what already happened in the data, so it
 * can never say something that isn't true.
 */

const WINDOW_MS = 7 * 86_400_000;
/** A pass shows "group chat is live" this long before it starts. */
const CHAT_NUDGE_MS = 72 * 3_600_000;
const LIMIT = 30;

export type ActivityTarget =
  | { type: "requests" }
  | { type: "hosted"; id: string }
  | { type: "group"; kind: "TABLE" | "MEETUP"; id: string }
  | { type: "plan"; source: "meetup"; id: string };

export interface ActivityItem {
  id: string;
  kind: "hello" | "joined" | "chat" | "club";
  title: string;
  body: string;
  at: Date;
  target: ActivityTarget;
}

export async function activityFor(me: string, now = new Date()): Promise<ActivityItem[]> {
  const since = new Date(now.getTime() - WINDOW_MS);
  const [hellos, joins, follows, passes] = await Promise.all([
    prisma.directThread.findMany({
      where: {
        status: DirectThreadStatus.PENDING,
        initiatedById: { not: me },
        OR: [{ userLowId: me }, { userHighId: me }],
        updatedAt: { gt: since },
      },
      select: {
        id: true,
        updatedAt: true,
        initiatedById: true,
        userLow: { select: { id: true, firstName: true } },
        userHigh: { select: { id: true, firstName: true } },
      },
    }),
    prisma.meetupRegistration.findMany({
      where: {
        meetup: { hostUserId: me, status: MeetupStatus.PUBLISHED },
        status: { in: [MeetupRegistrationStatus.CONFIRMED, MeetupRegistrationStatus.ATTENDED] },
        createdAt: { gt: since },
      },
      select: {
        id: true,
        seats: true,
        createdAt: true,
        user: { select: { firstName: true } },
        meetup: { select: { id: true, title: true } },
      },
    }),
    prisma.meetup.findMany({
      where: {
        status: MeetupStatus.PUBLISHED,
        createdAt: { gt: since },
        startsAt: { gt: now },
        hostUserId: { not: me },
        group: { members: { some: { userId: me } } },
      },
      select: { id: true, title: true, createdAt: true, group: { select: { name: true } } },
    }),
    listPasses(me, now),
  ]);

  const items: ActivityItem[] = [
    ...hellos.map((t): ActivityItem => {
      const them = t.userLow.id === t.initiatedById ? t.userLow : t.userHigh;
      return {
        id: `hello:${t.id}`,
        kind: "hello",
        title: `${them.firstName ?? "Someone"} said hi`,
        body: "Accept to start chatting, or ignore it. They won’t be told.",
        at: t.updatedAt,
        target: { type: "requests" },
      };
    }),
    ...joins.map((r): ActivityItem => ({
      id: `joined:${r.id}`,
      kind: "joined",
      title: `${r.user.firstName ?? "Someone"} joined your plan`,
      body: `${r.meetup.title}${r.seats > 1 ? ` · ${r.seats} spots` : ""}`,
      at: r.createdAt,
      target: { type: "hosted", id: r.meetup.id },
    })),
    ...follows.map((m): ActivityItem => ({
      id: `club:${m.id}`,
      kind: "club",
      title: `${m.group.name} posted a plan`,
      body: m.title,
      at: m.createdAt,
      target: { type: "plan", source: "meetup", id: m.id },
    })),
    ...passes.upcoming
      .filter((p) => p.status === "CONFIRMED" && new Date(p.startsAt).getTime() - now.getTime() < CHAT_NUDGE_MS)
      .map((p): ActivityItem => ({
        id: `chat:${p.source}:${p.planId}`,
        kind: "chat",
        title: "Your group chat is live",
        body: `${p.title}. Say hello before you meet.`,
        // Shown as "now": it is true for as long as the plan is coming up.
        at: now,
        target: { type: "group", kind: p.source === "table" ? "TABLE" : "MEETUP", id: p.planId },
      })),
  ];
  return items.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, LIMIT);
}
