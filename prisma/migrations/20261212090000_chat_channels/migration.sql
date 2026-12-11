-- Chats redesign: server-side read positions (unread counts that follow the
-- member across devices) and the plan a pre-event hello was sent from.

CREATE TYPE "ChatChannelKind" AS ENUM ('TABLE', 'MEETUP', 'DIRECT');

ALTER TABLE "direct_threads"
  ADD COLUMN "originKind" "ChatChannelKind",
  ADD COLUMN "originId" TEXT,
  -- Both or neither: an origin is a (kind, id) pair.
  ADD CONSTRAINT "direct_threads_origin_pair"
    CHECK (("originKind" IS NULL) = ("originId" IS NULL));

CREATE TABLE "chat_read_cursors" (
  "userId"     TEXT              NOT NULL,
  "kind"       "ChatChannelKind" NOT NULL,
  "channelId"  TEXT              NOT NULL,
  "lastReadAt" TIMESTAMP(3)      NOT NULL,
  "updatedAt"  TIMESTAMP(3)      NOT NULL,
  CONSTRAINT "chat_read_cursors_pkey" PRIMARY KEY ("userId", "kind", "channelId"),
  CONSTRAINT "chat_read_cursors_userId_fkey" FOREIGN KEY ("userId")
    REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
