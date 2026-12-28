-- Optional attribution only. Historical and non-storefront orders remain unassigned.
ALTER TABLE "Order" ADD COLUMN "analyticsVisitId" TEXT;
ALTER TYPE "AnalyticsEventType" ADD VALUE IF NOT EXISTS 'PRODUCT_VIEW';

CREATE TABLE "SalesTouch" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "brand" TEXT NOT NULL,
  "visit" TEXT NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "channel" TEXT NOT NULL,
  "device" TEXT NOT NULL,
  "step" TEXT NOT NULL,
  "productId" TEXT,
  "price" DOUBLE PRECISION,
  "availability" TEXT
);
CREATE INDEX "SalesTouch_brand_occurredAt_idx" ON "SalesTouch"("brand", "occurredAt");
CREATE INDEX "SalesTouch_occurredAt_idx" ON "SalesTouch"("occurredAt");
