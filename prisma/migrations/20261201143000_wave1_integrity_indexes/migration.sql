-- Wave 1: inventory indexes, payment lookup, support/connection FKs, active booking uniqueness

UPDATE "support_tickets" st
SET "bookingId" = NULL
WHERE "bookingId" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "bookings" b WHERE b."id" = st."bookingId");

DELETE FROM "connection_signals" cs
WHERE NOT EXISTS (SELECT 1 FROM "supper_tables" t WHERE t."id" = cs."tableId");

CREATE INDEX IF NOT EXISTS "venue_menus_venueId_idx" ON "venue_menus"("venueId");
CREATE INDEX IF NOT EXISTS "supper_tables_venueId_startsAt_idx" ON "supper_tables"("venueId", "startsAt");
CREATE INDEX IF NOT EXISTS "supper_tables_status_startsAt_idx" ON "supper_tables"("status", "startsAt");
CREATE INDEX IF NOT EXISTS "payments_providerRef_idx" ON "payments"("providerRef");
CREATE INDEX IF NOT EXISTS "support_tickets_bookingId_idx" ON "support_tickets"("bookingId");
CREATE INDEX IF NOT EXISTS "connection_signals_tableId_idx" ON "connection_signals"("tableId");

CREATE UNIQUE INDEX IF NOT EXISTS "bookings_userId_tableId_active_uniq"
ON "bookings"("userId", "tableId")
WHERE "status" IN ('PENDING_PAYMENT', 'CONFIRMED');

ALTER TABLE "support_tickets"
  DROP CONSTRAINT IF EXISTS "support_tickets_bookingId_fkey";
ALTER TABLE "support_tickets"
  ADD CONSTRAINT "support_tickets_bookingId_fkey"
  FOREIGN KEY ("bookingId") REFERENCES "bookings"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "connection_signals"
  DROP CONSTRAINT IF EXISTS "connection_signals_tableId_fkey";
ALTER TABLE "connection_signals"
  ADD CONSTRAINT "connection_signals_tableId_fkey"
  FOREIGN KEY ("tableId") REFERENCES "supper_tables"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;