ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'PACKER';
ALTER TABLE "User" ADD COLUMN "canPack" BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT "User_writer_packing" CHECK (NOT "canPack" OR role = 'WRITER');

CREATE TABLE "UnfControl" (
  id TEXT PRIMARY KEY DEFAULT 'inner', packing BOOLEAN NOT NULL DEFAULT true,
  onec BOOLEAN NOT NULL DEFAULT true, checking BOOLEAN NOT NULL DEFAULT true,
  fiscal BOOLEAN NOT NULL DEFAULT true, alerts BOOLEAN NOT NULL DEFAULT false,
  "alertsSince" TIMESTAMP(3), "changedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "UnfControl" (id) VALUES ('inner');

CREATE TABLE "UnfNotice" (
  id TEXT PRIMARY KEY, "text" TEXT NOT NULL, status TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "UnfNotice_createdAt_idx" ON "UnfNotice"("createdAt");

CREATE TABLE "UnfWork" (
  id TEXT PRIMARY KEY, number SERIAL NOT NULL UNIQUE, practice BOOLEAN NOT NULL DEFAULT false,
  "sourceId" TEXT UNIQUE REFERENCES "Order"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "ownerId" TEXT REFERENCES "User"(id) ON DELETE SET NULL ON UPDATE CASCADE,
  "practiceItems" JSONB, "problemItem" TEXT, "problemKind" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((practice AND "sourceId" IS NULL AND "practiceItems" IS NOT NULL)
    OR (NOT practice AND "sourceId" IS NOT NULL AND "sourceId"=id))
);
INSERT INTO "UnfWork" (id,"sourceId")
SELECT id,id FROM "Order" WHERE id IN (
 SELECT "orderId" FROM "UnfTestEvent" UNION SELECT "orderId" FROM "UnfTestCompletion"
 UNION SELECT "orderId" FROM "OrderItem" WHERE id IN
 (SELECT "itemId" FROM "UnfTestScan" UNION SELECT "itemId" FROM "UnfTestLine")
);
ALTER TABLE "UnfTestEvent" DROP CONSTRAINT "UnfTestEvent_orderId_fkey",
  ADD FOREIGN KEY ("orderId") REFERENCES "UnfWork"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  ADD COLUMN fingerprint TEXT, ADD COLUMN actor TEXT, ADD COLUMN title TEXT;
CREATE INDEX "UnfTestEvent_fingerprint_idx" ON "UnfTestEvent"(fingerprint);
ALTER TABLE "UnfTestCompletion" DROP CONSTRAINT "UnfTestCompletion_orderId_fkey",
  ADD FOREIGN KEY ("orderId") REFERENCES "UnfWork"(id) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UnfTestScan" DROP CONSTRAINT "UnfTestScan_itemId_fkey",
  ADD COLUMN "sourceItemId" TEXT REFERENCES "OrderItem"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  ADD COLUMN "workId" TEXT REFERENCES "UnfWork"(id) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UnfTestLine" DROP CONSTRAINT "UnfTestLine_itemId_fkey",
  ADD COLUMN "sourceItemId" TEXT UNIQUE REFERENCES "OrderItem"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  ADD COLUMN "workId" TEXT REFERENCES "UnfWork"(id) ON DELETE CASCADE ON UPDATE CASCADE;
UPDATE "UnfTestScan" s SET "sourceItemId"=i.id,"workId"=i."orderId" FROM "OrderItem" i WHERE s."itemId"=i.id;
UPDATE "UnfTestLine" s SET "sourceItemId"=i.id,"workId"=i."orderId" FROM "OrderItem" i WHERE s."itemId"=i.id;
ALTER TABLE "UnfTestScan" ALTER COLUMN "workId" SET NOT NULL;
ALTER TABLE "UnfTestLine" ALTER COLUMN "workId" SET NOT NULL;
CREATE INDEX "UnfTestScan_workId_idx" ON "UnfTestScan"("workId");
CREATE INDEX "UnfTestLine_workId_idx" ON "UnfTestLine"("workId");
