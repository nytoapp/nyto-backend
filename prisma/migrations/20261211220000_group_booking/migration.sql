-- Group booking: squad sizes, group offers, private seat locks, and a price
-- snapshot on every hold. Purely additive; legacy rows keep NULL snapshots
-- and are priced the old way.

ALTER TABLE "bookings"
  ADD COLUMN "lockedSeats"    INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "subtotalAmount" INTEGER,
  ADD COLUMN "discountPct"    INTEGER,
  ADD COLUMN "discountAmount" INTEGER,
  ADD COLUMN "holdFeeAmount"  INTEGER,
  ADD COLUMN "gstAmount"      INTEGER,
  ADD COLUMN "totalAmount"    INTEGER;

ALTER TABLE "meetup_registrations"
  ADD COLUMN "subtotalAmount" INTEGER,
  ADD COLUMN "discountPct"    INTEGER,
  ADD COLUMN "discountAmount" INTEGER,
  ADD COLUMN "gstAmount"      INTEGER,
  ADD COLUMN "totalAmount"    INTEGER;

ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_lockedSeats_check" CHECK ("lockedSeats" >= 0),
  ADD CONSTRAINT "bookings_discountPct_check" CHECK ("discountPct" IS NULL OR "discountPct" BETWEEN 0 AND 100),
  ADD CONSTRAINT "bookings_amounts_check" CHECK (
    COALESCE("subtotalAmount", 0) >= 0 AND COALESCE("discountAmount", 0) >= 0 AND
    COALESCE("holdFeeAmount", 0) >= 0 AND COALESCE("gstAmount", 0) >= 0 AND
    COALESCE("totalAmount", 0) >= 0
  );

ALTER TABLE "meetup_registrations"
  ADD CONSTRAINT "meetup_registrations_seats_check" CHECK ("seats" >= 1),
  ADD CONSTRAINT "meetup_registrations_discountPct_check" CHECK ("discountPct" IS NULL OR "discountPct" BETWEEN 0 AND 100),
  ADD CONSTRAINT "meetup_registrations_amounts_check" CHECK (
    COALESCE("subtotalAmount", 0) >= 0 AND COALESCE("discountAmount", 0) >= 0 AND
    COALESCE("gstAmount", 0) >= 0 AND COALESCE("totalAmount", 0) >= 0
  );
