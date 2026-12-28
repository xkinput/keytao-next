-- CreateEnum
CREATE TYPE "MarketItemKind" AS ENUM ('theme', 'keyboard');

-- CreateEnum
CREATE TYPE "MarketItemStatus" AS ENUM ('PUBLISHED', 'HIDDEN');

-- CreateEnum
CREATE TYPE "MarketReportReason" AS ENUM ('infringement', 'sexual', 'violence', 'spam', 'other');

-- CreateTable
CREATE TABLE "market_items" (
    "id" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "kind" "MarketItemKind" NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "formatVersion" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "contentBytes" INTEGER NOT NULL,
    "status" "MarketItemStatus" NOT NULL DEFAULT 'PUBLISHED',
    "note" TEXT,
    "createAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "market_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "market_reports" (
    "id" SERIAL NOT NULL,
    "itemId" TEXT NOT NULL,
    "reason" "MarketReportReason" NOT NULL,
    "detail" TEXT,
    "reporterId" INTEGER,
    "reporterKey" TEXT NOT NULL,
    "createAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "handled" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "market_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "market_items_status_kind_publishedAt_id_idx" ON "market_items"("status", "kind", "publishedAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "market_items_userId_createAt_idx" ON "market_items"("userId", "createAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "market_items_userId_kind_contentHash_key" ON "market_items"("userId", "kind", "contentHash");

-- CreateIndex
CREATE INDEX "market_reports_itemId_handled_idx" ON "market_reports"("itemId", "handled");

-- CreateIndex
CREATE INDEX "market_reports_itemId_handled_reporterKey_idx" ON "market_reports"("itemId", "handled", "reporterKey");

-- CreateIndex
CREATE UNIQUE INDEX "market_reports_open_item_reporter_key" ON "market_reports"("itemId", "reporterKey") WHERE "handled" = false;

-- CreateIndex
CREATE INDEX "market_reports_handled_createAt_idx" ON "market_reports"("handled", "createAt" DESC);

-- AddForeignKey
ALTER TABLE "market_items" ADD CONSTRAINT "market_items_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "market_reports" ADD CONSTRAINT "market_reports_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "market_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "market_reports" ADD CONSTRAINT "market_reports_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
