-- Spare spots: members post a spare movie ticket, game place or table seat;
-- others nearby claim it. Additive only: four new tables, nothing altered.
-- CreateEnum
CREATE TYPE "SpareKind" AS ENUM ('MOVIE', 'SPORTS', 'DINING');

-- CreateEnum
CREATE TYPE "SpareStatus" AS ENUM ('OPEN', 'CANCELLED');

-- CreateTable
CREATE TABLE "spare_posts" (
    "id" TEXT NOT NULL,
    "posterId" TEXT NOT NULL,
    "kind" "SpareKind" NOT NULL,
    "title" TEXT NOT NULL,
    "venueName" TEXT NOT NULL,
    "area" TEXT,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "spots" INTEGER NOT NULL,
    "pricePerSpot" INTEGER,
    "faceValue" INTEGER,
    "seats" TEXT,
    "note" TEXT,
    "status" "SpareStatus" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "spare_posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "spare_tickets" (
    "postId" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "spare_tickets_pkey" PRIMARY KEY ("postId")
);

-- CreateTable
CREATE TABLE "spare_claims" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "spare_claims_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "spare_reports" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "spare_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "spare_posts_status_startsAt_idx" ON "spare_posts"("status", "startsAt");

-- CreateIndex
CREATE INDEX "spare_posts_posterId_idx" ON "spare_posts"("posterId");

-- CreateIndex
CREATE INDEX "spare_claims_userId_idx" ON "spare_claims"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "spare_claims_postId_userId_key" ON "spare_claims"("postId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "spare_reports_postId_userId_key" ON "spare_reports"("postId", "userId");

-- AddForeignKey
ALTER TABLE "spare_posts" ADD CONSTRAINT "spare_posts_posterId_fkey" FOREIGN KEY ("posterId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spare_tickets" ADD CONSTRAINT "spare_tickets_postId_fkey" FOREIGN KEY ("postId") REFERENCES "spare_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spare_claims" ADD CONSTRAINT "spare_claims_postId_fkey" FOREIGN KEY ("postId") REFERENCES "spare_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spare_claims" ADD CONSTRAINT "spare_claims_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spare_reports" ADD CONSTRAINT "spare_reports_postId_fkey" FOREIGN KEY ("postId") REFERENCES "spare_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spare_reports" ADD CONSTRAINT "spare_reports_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

