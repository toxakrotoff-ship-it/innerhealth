CREATE TABLE "WholesaleCatalog" (
    "brand" TEXT NOT NULL PRIMARY KEY,
    "version" INTEGER NOT NULL DEFAULT 0,
    "items" JSONB,
    "presentation" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "WholesaleCatalog" ("brand") VALUES ('inner');
