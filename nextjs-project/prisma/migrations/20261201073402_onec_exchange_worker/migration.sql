-- CreateEnum
CREATE TYPE "OnecAttemptKind" AS ENUM ('SEND', 'RECONCILE');

-- CreateEnum
CREATE TYPE "OnecAttemptStatus" AS ENUM ('STARTED', 'SUCCEEDED', 'RETRYABLE', 'REJECTED', 'UNKNOWN', 'ABSENT', 'EXPIRED');

-- AlterTable
ALTER TABLE "OnecOutboxEvent" ADD COLUMN     "attemptCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "completedAt" TIMESTAMP(3),
ADD COLUMN     "externalDocumentId" TEXT,
ADD COLUMN     "lastErrorCode" TEXT,
ADD COLUMN     "leaseExpiresAt" TIMESTAMP(3),
ADD COLUMN     "leaseToken" TEXT,
ADD COLUMN     "needsReconciliation" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE "OnecExchangeAttempt" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "kind" "OnecAttemptKind" NOT NULL,
    "status" "OnecAttemptStatus" NOT NULL DEFAULT 'STARTED',
    "errorCode" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "OnecExchangeAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OnecExchangeAttempt_eventId_number_key" ON "OnecExchangeAttempt"("eventId", "number");

-- CreateIndex
CREATE INDEX "OnecOutboxEvent_brand_status_nextAttemptAt_id_idx" ON "OnecOutboxEvent"("brand", "status", "nextAttemptAt", "id");

-- CreateIndex
CREATE INDEX "OnecOutboxEvent_brand_status_leaseExpiresAt_idx" ON "OnecOutboxEvent"("brand", "status", "leaseExpiresAt");

-- AddForeignKey
ALTER TABLE "OnecExchangeAttempt" ADD CONSTRAINT "OnecExchangeAttempt_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "OnecOutboxEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
