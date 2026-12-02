ALTER TYPE "OnecEventType" ADD VALUE IF NOT EXISTS 'ORDER_ADJUSTED';
ALTER TYPE "OnecEventType" ADD VALUE IF NOT EXISTS 'ORDER_CANCELLED';

ALTER TABLE "OnecOutboxEvent" ADD COLUMN "predecessorId" TEXT;
CREATE INDEX "OnecOutboxEvent_predecessorId_idx" ON "OnecOutboxEvent"("predecessorId");
ALTER TABLE "OnecOutboxEvent" ADD CONSTRAINT "OnecOutboxEvent_predecessorId_fkey"
  FOREIGN KEY ("predecessorId") REFERENCES "OnecOutboxEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
