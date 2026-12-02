-- AlterTable
ALTER TABLE "OnecOutboxEvent" ADD COLUMN     "attemptsInCycle" INTEGER NOT NULL DEFAULT 0;

-- Preserve the automatic retry budget of events created before manual retry cycles existed.
UPDATE "OnecOutboxEvent" SET "attemptsInCycle" = "attemptCount";

-- CreateTable
CREATE TABLE "OnecManualRetry" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "previousAttemptCount" INTEGER NOT NULL,
    "previousErrorCode" TEXT,
    "needsReconciliation" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OnecManualRetry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OnecManualRetry_eventId_createdAt_idx" ON "OnecManualRetry"("eventId", "createdAt");

-- AddForeignKey
ALTER TABLE "OnecManualRetry" ADD CONSTRAINT "OnecManualRetry_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "OnecOutboxEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
