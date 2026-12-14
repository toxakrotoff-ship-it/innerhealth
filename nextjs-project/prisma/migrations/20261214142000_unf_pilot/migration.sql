-- Earlier training scans must be rechecked before a simulated sale.
ALTER TABLE "UnfTestScan"
  ADD COLUMN "result" TEXT NOT NULL DEFAULT 'offline' CHECK ("result" IN ('success','invalid','sold','offline','timeout')),
  ADD COLUMN "acceptedAt" TIMESTAMP(3),
  ADD COLUMN "returned" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "UnfTestCompletion"
  ADD COLUMN "contents" TEXT,
  ADD COLUMN "saleId" TEXT,
  ADD COLUMN "acceptedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "UnfTestCompletion_saleId_key" ON "UnfTestCompletion"("saleId");

CREATE TABLE "UnfTestLine" (
  "itemId" TEXT NOT NULL PRIMARY KEY REFERENCES "OrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "guid" TEXT NOT NULL,
  "gtin" TEXT NOT NULL,
  "picked" INTEGER NOT NULL DEFAULT 0 CHECK ("picked" >= 0),
  "returned" INTEGER NOT NULL DEFAULT 0 CHECK ("returned" BETWEEN 0 AND "picked")
);

CREATE TABLE "UnfTestEvent" (
  "orderId" TEXT NOT NULL REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "version" INTEGER NOT NULL,
  "stage" TEXT NOT NULL CHECK ("stage" IN ('open','packed','pending','sold','partial','returned','cancelled')),
  "adminId" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "failure" TEXT,
  "itemId" TEXT,
  "tail" TEXT,
  "operationId" TEXT,
  "scanId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("orderId", "version")
);
CREATE INDEX "UnfTestEvent_createdAt_idx" ON "UnfTestEvent"("createdAt");
