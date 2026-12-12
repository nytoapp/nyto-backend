-- Onboarding "What brings you to NYTO?" answers (multi-select).
ALTER TABLE "users" ADD COLUMN "intents" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
