-- No historical replay. New web orders are matched once after payment verification.
CREATE TABLE "StorePurchase" (
    "orderId" TEXT NOT NULL,
    "clientId" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "capturedAt" TIMESTAMP(3),
    "total" DOUBLE PRECISION,
    "state" TEXT NOT NULL DEFAULT 'waiting',
    "claimedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StorePurchase_pkey" PRIMARY KEY ("orderId"),
    CONSTRAINT "StorePurchase_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "StorePurchase_state_confirmedAt_idx" ON "StorePurchase"("state", "confirmedAt");
