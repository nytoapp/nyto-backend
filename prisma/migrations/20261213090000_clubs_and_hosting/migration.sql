-- Step 6: member-hosted plans, Find Company plans and club pages.

CREATE TYPE "PlanMode" AS ENUM ('SEATS', 'FIND_COMPANY');

ALTER TABLE "meetups"
  ADD COLUMN "mode" "PlanMode" NOT NULL DEFAULT 'SEATS',
  ADD COLUMN "area" TEXT;

-- Find Company plans never take money through NYTO.
ALTER TABLE "meetups"
  ADD CONSTRAINT "meetups_find_company_is_free"
  CHECK ("mode" <> 'FIND_COMPANY' OR "ticketAmount" = 0);

ALTER TABLE "meetup_groups"
  ADD COLUMN "coverImageUrl" TEXT,
  ADD COLUMN "tagline" TEXT,
  ADD COLUMN "latestUpdate" TEXT,
  ADD COLUMN "latestUpdateAt" TIMESTAMP(3),
  ADD COLUMN "verified" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "ownerUserId" TEXT;

ALTER TABLE "meetup_groups"
  ADD CONSTRAINT "meetup_groups_ownerUserId_fkey"
  FOREIGN KEY ("ownerUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "meetup_groups_ownerUserId_idx" ON "meetup_groups"("ownerUserId");
