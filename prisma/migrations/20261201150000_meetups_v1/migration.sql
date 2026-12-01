-- Meetups v1 domain + dual-target payments

CREATE TYPE "MeetupKind" AS ENUM ('FREE', 'PAID');
CREATE TYPE "MeetupStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'UNPUBLISHED', 'COMPLETED', 'CANCELLED');
CREATE TYPE "MeetupRegistrationStatus" AS ENUM ('PENDING_PAYMENT', 'CONFIRMED', 'CANCELLED', 'ATTENDED', 'NO_SHOW');

CREATE TABLE "meetup_groups" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "interests" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "city" TEXT NOT NULL DEFAULT 'Hyderabad',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meetup_groups_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "meetup_groups_slug_key" ON "meetup_groups"("slug");
CREATE INDEX "meetup_groups_isActive_city_idx" ON "meetup_groups"("isActive", "city");

CREATE TABLE "meetup_group_members" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meetup_group_members_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "meetup_group_members_groupId_userId_key" ON "meetup_group_members"("groupId", "userId");
CREATE INDEX "meetup_group_members_userId_idx" ON "meetup_group_members"("userId");

CREATE TABLE "meetups" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "kind" "MeetupKind" NOT NULL,
    "status" "MeetupStatus" NOT NULL DEFAULT 'DRAFT',
    "title" TEXT NOT NULL,
    "description" TEXT,
    "category" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "capacity" INTEGER NOT NULL DEFAULT 30,
    "publicLocation" TEXT NOT NULL,
    "exactLocation" TEXT,
    "venueId" TEXT,
    "hostUserId" TEXT,
    "hostLabel" TEXT,
    "ticketAmount" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meetups_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "meetups_status_startsAt_idx" ON "meetups"("status", "startsAt");
CREATE INDEX "meetups_groupId_startsAt_idx" ON "meetups"("groupId", "startsAt");
CREATE INDEX "meetups_venueId_startsAt_idx" ON "meetups"("venueId", "startsAt");
CREATE INDEX "meetups_kind_status_idx" ON "meetups"("kind", "status");

CREATE TABLE "meetup_registrations" (
    "id" TEXT NOT NULL,
    "meetupId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "MeetupRegistrationStatus" NOT NULL DEFAULT 'PENDING_PAYMENT',
    "seats" INTEGER NOT NULL DEFAULT 1,
    "amountPaid" INTEGER,
    "checkInCode" TEXT,
    "paidAt" TIMESTAMP(3),
    "checkedInAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meetup_registrations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "meetup_registrations_checkInCode_key" ON "meetup_registrations"("checkInCode");
CREATE UNIQUE INDEX "meetup_registrations_meetupId_userId_key" ON "meetup_registrations"("meetupId", "userId");
CREATE INDEX "meetup_registrations_userId_status_idx" ON "meetup_registrations"("userId", "status");
CREATE INDEX "meetup_registrations_meetupId_status_idx" ON "meetup_registrations"("meetupId", "status");

CREATE TABLE "meetup_messages" (
    "id" TEXT NOT NULL,
    "meetupId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "clientMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meetup_messages_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "meetup_messages_meetupId_createdAt_idx" ON "meetup_messages"("meetupId", "createdAt");
CREATE INDEX "meetup_messages_meetupId_clientMessageId_idx" ON "meetup_messages"("meetupId", "clientMessageId");

-- Dual-target payments: booking OR meetup registration
ALTER TABLE "payments" ALTER COLUMN "bookingId" DROP NOT NULL;
ALTER TABLE "payments" ADD COLUMN "meetupRegistrationId" TEXT;

CREATE UNIQUE INDEX "payments_meetupRegistrationId_key" ON "payments"("meetupRegistrationId");

ALTER TABLE "payments" ADD CONSTRAINT "payments_exactly_one_target"
  CHECK (
    ("bookingId" IS NOT NULL AND "meetupRegistrationId" IS NULL)
    OR ("bookingId" IS NULL AND "meetupRegistrationId" IS NOT NULL)
  );

ALTER TABLE "meetup_group_members" ADD CONSTRAINT "meetup_group_members_groupId_fkey"
  FOREIGN KEY ("groupId") REFERENCES "meetup_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "meetup_group_members" ADD CONSTRAINT "meetup_group_members_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "meetups" ADD CONSTRAINT "meetups_groupId_fkey"
  FOREIGN KEY ("groupId") REFERENCES "meetup_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "meetups" ADD CONSTRAINT "meetups_venueId_fkey"
  FOREIGN KEY ("venueId") REFERENCES "venues"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "meetups" ADD CONSTRAINT "meetups_hostUserId_fkey"
  FOREIGN KEY ("hostUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "meetup_registrations" ADD CONSTRAINT "meetup_registrations_meetupId_fkey"
  FOREIGN KEY ("meetupId") REFERENCES "meetups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "meetup_registrations" ADD CONSTRAINT "meetup_registrations_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "meetup_messages" ADD CONSTRAINT "meetup_messages_meetupId_fkey"
  FOREIGN KEY ("meetupId") REFERENCES "meetups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "meetup_messages" ADD CONSTRAINT "meetup_messages_senderId_fkey"
  FOREIGN KEY ("senderId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "payments" ADD CONSTRAINT "payments_meetupRegistrationId_fkey"
  FOREIGN KEY ("meetupRegistrationId") REFERENCES "meetup_registrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
