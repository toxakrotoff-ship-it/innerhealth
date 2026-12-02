CREATE TABLE "YcpCheckout" (
  "id" TEXT NOT NULL,
  "brand" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "externalOrderId" TEXT,
  "externalOrderNumber" INTEGER,
  "state" TEXT NOT NULL DEFAULT 'reserved',
  "paymentMethod" TEXT,
  "acquiringId" TEXT,
  "reservedItems" JSONB NOT NULL,
  "delivery" JSONB NOT NULL,
  "placedPayload" JSONB,
  "purchasedItems" JSONB,
  "deliveryStatuses" JSONB NOT NULL,
  "trackingUrl" TEXT,
  "barcodeUrl" TEXT,
  "refundRequired" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "YcpCheckout_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "YcpCheckout_orderId_key" ON "YcpCheckout"("orderId");
CREATE UNIQUE INDEX "YcpCheckout_brand_sessionId_key" ON "YcpCheckout"("brand", "sessionId");
CREATE UNIQUE INDEX "YcpCheckout_brand_externalOrderId_key" ON "YcpCheckout"("brand", "externalOrderId");
CREATE INDEX "YcpCheckout_brand_state_createdAt_idx" ON "YcpCheckout"("brand", "state", "createdAt");
ALTER TABLE "YcpCheckout" ADD CONSTRAINT "YcpCheckout_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
