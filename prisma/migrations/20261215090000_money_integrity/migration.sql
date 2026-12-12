-- Money integrity: payment records are never deleted with what they paid for,
-- one Razorpay payment can be captured only once, accounts are anonymised
-- instead of deleted, and host screens get an index.

-- Payments survive deletes of their booking / registration.
ALTER TABLE "payments" DROP CONSTRAINT "payments_bookingId_fkey";
ALTER TABLE "payments" ADD CONSTRAINT "payments_bookingId_fkey"
  FOREIGN KEY ("bookingId") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "payments" DROP CONSTRAINT "payments_meetupRegistrationId_fkey";
ALTER TABLE "payments" ADD CONSTRAINT "payments_meetupRegistrationId_fkey"
  FOREIGN KEY ("meetupRegistrationId") REFERENCES "meetup_registrations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Registrations (and their payments) survive deletes of the meetup, the
-- member or the club.
ALTER TABLE "meetup_registrations" DROP CONSTRAINT "meetup_registrations_meetupId_fkey";
ALTER TABLE "meetup_registrations" ADD CONSTRAINT "meetup_registrations_meetupId_fkey"
  FOREIGN KEY ("meetupId") REFERENCES "meetups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "meetup_registrations" DROP CONSTRAINT "meetup_registrations_userId_fkey";
ALTER TABLE "meetup_registrations" ADD CONSTRAINT "meetup_registrations_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "meetups" DROP CONSTRAINT "meetups_groupId_fkey";
ALTER TABLE "meetups" ADD CONSTRAINT "meetups_groupId_fkey"
  FOREIGN KEY ("groupId") REFERENCES "meetup_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A Razorpay payment id pays for at most one seat. Partial: pending rows hold
-- order ids, and refunded/failed history may repeat.
CREATE UNIQUE INDEX "payments_captured_providerRef_key"
  ON "payments"("providerRef") WHERE "status" = 'CAPTURED' AND "providerRef" IS NOT NULL;

-- Host screens filter a host's live plans by start time.
CREATE INDEX "meetups_hostUserId_status_startsAt_idx" ON "meetups"("hostUserId", "status", "startsAt");

-- Account deletion anonymises the member.
ALTER TABLE "users" ADD COLUMN "deletedAt" TIMESTAMP(3);
