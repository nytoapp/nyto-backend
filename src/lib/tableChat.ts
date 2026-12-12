import type { SupperTable, TableStatus } from "@prisma/client";
import { env } from "../config/env";

export type TableChatLifecycle =
  | "ACTIVE"
  | "GRACE_PERIOD"
  | "DISABLED";

export type TableChatWindow = {
  state: TableChatLifecycle;
  canSend: boolean;
  /** The plan was called off: the chat is closed for that reason, not because it ended. */
  cancelled: boolean;
  eventEndsAt: string;
  chatClosesAt: string;
  gracePeriodHours: number;
  eventDurationHours: number;
};

type TableLike = Pick<SupperTable, "startsAt" | "status">;

const HOUR_MS = 60 * 60 * 1000;

/**
 * The life of any group chat: open until the event ends, then a grace period
 * for "thanks, that was fun", then read-only. A cancelled plan is read-only
 * at once. [endsAt] overrides the default event length when a plan has one.
 */
export function computeChatWindow(
  input: { startsAt: Date; endsAt?: Date | null; cancelled: boolean },
  now = new Date(),
): TableChatWindow {
  const eventDurationHours = env.TABLE_EVENT_DURATION_HOURS;
  const gracePeriodHours = env.TABLE_CHAT_GRACE_PERIOD_HOURS;

  const eventEndsAt =
    input.endsAt ??
    new Date(new Date(input.startsAt).getTime() + eventDurationHours * HOUR_MS);
  const chatClosesAt = new Date(eventEndsAt.getTime() + gracePeriodHours * HOUR_MS);

  const state: TableChatLifecycle = input.cancelled
    ? "DISABLED"
    : now < eventEndsAt
      ? "ACTIVE"
      : now < chatClosesAt
        ? "GRACE_PERIOD"
        : "DISABLED";

  return {
    state,
    canSend: state !== "DISABLED",
    cancelled: input.cancelled,
    eventEndsAt: eventEndsAt.toISOString(),
    chatClosesAt: chatClosesAt.toISOString(),
    gracePeriodHours,
    eventDurationHours,
  };
}

export function getTableChatWindow(table: TableLike, now = new Date()): TableChatWindow {
  return computeChatWindow(
    {
      startsAt: table.startsAt,
      cancelled: table.status === ("CANCELLED" as TableStatus),
    },
    now,
  );
}

export function publicUserBrief(user: {
  id: string;
  firstName: string | null;
  fullName: string;
}) {
  // Members only ever see each other's first name. Without one saved, use
  // the first word of the full name, never the surname.
  const name =
    user.firstName?.trim() ||
    user.fullName?.trim().split(/\s+/)[0] ||
    "Guest";
  return {
    id: user.id,
    firstName: name,
    initial: name[0]?.toUpperCase() ?? "?",
  };
}
