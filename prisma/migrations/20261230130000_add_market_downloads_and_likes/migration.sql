-- AlterTable
ALTER TABLE "market_items" ADD COLUMN     "downloadCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "likeCount" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "market_downloads" (
    "itemId" TEXT NOT NULL,
    "actorKey" TEXT NOT NULL,
    "userId" INTEGER,
    "likedAt" TIMESTAMP(3),
    "createAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "market_downloads_pkey" PRIMARY KEY ("itemId","actorKey")
);

-- CreateIndex
CREATE INDEX "market_downloads_userId_createAt_idx" ON "market_downloads"("userId", "createAt" DESC);

-- CreateIndex
CREATE INDEX "market_items_status_kind_downloadCount_publishedAt_id_idx" ON "market_items"("status", "kind", "downloadCount" DESC, "publishedAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "market_items_status_kind_likeCount_publishedAt_id_idx" ON "market_items"("status", "kind", "likeCount" DESC, "publishedAt" DESC, "id" DESC);

-- AddForeignKey
ALTER TABLE "market_downloads" ADD CONSTRAINT "market_downloads_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "market_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "market_downloads" ADD CONSTRAINT "market_downloads_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
