-- Tiered cancellation refunds: the amount owed back is fixed at cancel time.
ALTER TABLE "payments"
  ADD COLUMN "refundAmount" INTEGER,
  ADD CONSTRAINT "payments_refund_amount_range"
    CHECK ("refundAmount" IS NULL OR ("refundAmount" >= 0 AND "refundAmount" <= "amount"));
