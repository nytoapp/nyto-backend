-- Explore presentation: photos, readiness notes, crowd minimums, host/audience.
-- Additive only; every new column is nullable or has a default.

CREATE TYPE "PlanHostType" AS ENUM ('NYTO_ORIGINAL', 'COMMUNITY', 'VENUE', 'MEMBER');
CREATE TYPE "PlanAudience" AS ENUM ('OPEN', 'SOLO', 'COUPLES', 'WOMEN_LED');

ALTER TABLE "venues"
  ADD COLUMN "coverImageUrl" TEXT,
  ADD COLUMN "photoUrls" TEXT[] DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "supper_tables"
  ADD COLUMN "title" TEXT,
  ADD COLUMN "coverImageUrl" TEXT,
  ADD COLUMN "photoUrls" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "arrivalNote" TEXT,
  ADD COLUMN "dressCode" TEXT,
  ADD COLUMN "minGuests" INTEGER NOT NULL DEFAULT 4;

ALTER TABLE "meetups"
  ADD COLUMN "subtitle" TEXT,
  ADD COLUMN "coverImageUrl" TEXT,
  ADD COLUMN "photoUrls" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "arrivalNote" TEXT,
  ADD COLUMN "dressCode" TEXT,
  ADD COLUMN "inclusions" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "paymentNote" TEXT,
  ADD COLUMN "minGuests" INTEGER NOT NULL DEFAULT 2,
  ADD COLUMN "hostType" "PlanHostType" NOT NULL DEFAULT 'COMMUNITY',
  ADD COLUMN "audience" "PlanAudience" NOT NULL DEFAULT 'OPEN',
  ADD COLUMN "bookingOpensAt" TIMESTAMP(3);

ALTER TABLE "meetups"
  ADD CONSTRAINT "meetups_minGuests_positive" CHECK ("minGuests" >= 1),
  ADD CONSTRAINT "meetups_minGuests_le_capacity" CHECK ("minGuests" <= "capacity");
ALTER TABLE "supper_tables"
  ADD CONSTRAINT "supper_tables_minGuests_range" CHECK ("minGuests" >= 1 AND "minGuests" <= "capacity");

CREATE INDEX "meetups_status_bookingOpensAt_idx" ON "meetups"("status", "bookingOpensAt");
