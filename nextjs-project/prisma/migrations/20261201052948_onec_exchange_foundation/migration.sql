-- CreateEnum
CREATE TYPE "OnecEventType" AS ENUM ('ORDER_PAID');

-- CreateEnum
CREATE TYPE "OnecOutboxStatus" AS ENUM ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "OnecOutboxEvent" (
    "id" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "eventType" "OnecEventType" NOT NULL,
    "sourceId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "OnecOutboxStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OnecOutboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OnecProductLink" (
    "id" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OnecProductLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OnecOutboxEvent_idempotencyKey_key" ON "OnecOutboxEvent"("idempotencyKey");

-- CreateIndex
CREATE INDEX "OnecOutboxEvent_brand_status_createdAt_id_idx" ON "OnecOutboxEvent"("brand", "status", "createdAt", "id");

-- CreateIndex
CREATE INDEX "OnecOutboxEvent_sourceId_idx" ON "OnecOutboxEvent"("sourceId");

-- CreateIndex
CREATE INDEX "OnecProductLink_brand_createdAt_id_idx" ON "OnecProductLink"("brand", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "OnecProductLink_brand_productId_key" ON "OnecProductLink"("brand", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "OnecProductLink_brand_externalId_key" ON "OnecProductLink"("brand", "externalId");

-- AddForeignKey
ALTER TABLE "OnecProductLink" ADD CONSTRAINT "OnecProductLink_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
