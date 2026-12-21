-- When a member is usually free (morning | afternoon | evening | weekend),
-- picked in onboarding. Additive only: existing rows get an empty list.
ALTER TABLE "users" ADD COLUMN "freeTimes" TEXT[] DEFAULT ARRAY[]::TEXT[];
