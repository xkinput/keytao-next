-- AlterEnum
ALTER TYPE "MarketItemKind" ADD VALUE IF NOT EXISTS 'scheme';

-- AlterTable
ALTER TABLE "market_items" ADD COLUMN "source" TEXT,
ADD COLUMN "schemeMeta" JSONB;

-- CreateTable
CREATE TABLE "market_files" (
    "id" TEXT NOT NULL,
    "userId" INTEGER,
    "itemId" TEXT,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "inPublic" BOOLEAN NOT NULL DEFAULT false,
    "createAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),

    CONSTRAINT "market_files_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "market_files_itemId_key" ON "market_files"("itemId");

-- CreateIndex
CREATE UNIQUE INDEX "market_files_storageKey_key" ON "market_files"("storageKey");

-- CreateIndex
CREATE INDEX "market_files_itemId_inPublic_createAt_idx" ON "market_files"("itemId", "inPublic", "createAt");

-- CreateIndex
CREATE INDEX "market_files_userId_itemId_createAt_idx" ON "market_files"("userId", "itemId", "createAt");

-- AddForeignKey
ALTER TABLE "market_files" ADD CONSTRAINT "market_files_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "market_files" ADD CONSTRAINT "market_files_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "market_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;
