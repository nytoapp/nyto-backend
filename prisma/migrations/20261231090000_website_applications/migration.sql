-- CreateEnum
CREATE TYPE "WebsiteApplicantRole" AS ENUM ('GUEST', 'HOST', 'VENUE', 'ARENA', 'SPORTS_ORGANISER', 'CLUB', 'NGO', 'CREATOR');

-- CreateEnum
CREATE TYPE "WebsiteApplicationStatus" AS ENUM ('NEW', 'CONTACTED', 'QUALIFIED', 'DECLINED');

-- CreateTable
CREATE TABLE "WebsiteApplication" (
    "id" TEXT NOT NULL,
    "role" "WebsiteApplicantRole" NOT NULL,
    "status" "WebsiteApplicationStatus" NOT NULL DEFAULT 'NEW',
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "area" TEXT,
    "organisation" TEXT,
    "instagram" TEXT,
    "message" TEXT,
    "details" JSONB,
    "whatsappConsent" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WebsiteApplication_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WebsiteApplication_status_createdAt_idx" ON "WebsiteApplication"("status", "createdAt");

-- CreateIndex
CREATE INDEX "WebsiteApplication_role_createdAt_idx" ON "WebsiteApplication"("role", "createdAt");

-- CreateIndex
CREATE INDEX "WebsiteApplication_phone_idx" ON "WebsiteApplication"("phone");

