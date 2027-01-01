-- CreateTable
CREATE TABLE "market_pictures" (
    "id" TEXT NOT NULL,
    "userId" INTEGER,
    "itemId" TEXT,
    "sha256" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL,
    "previewKey" TEXT NOT NULL,
    "inPublic" BOOLEAN NOT NULL DEFAULT false,
    "createAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),

    CONSTRAINT "market_pictures_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "market_pictures_storageKey_key" ON "market_pictures"("storageKey");

-- CreateIndex
CREATE UNIQUE INDEX "market_pictures_previewKey_key" ON "market_pictures"("previewKey");

-- CreateIndex
CREATE INDEX "market_pictures_itemId_inPublic_createAt_idx" ON "market_pictures"("itemId", "inPublic", "createAt");

-- CreateIndex
CREATE INDEX "market_pictures_userId_itemId_createAt_idx" ON "market_pictures"("userId", "itemId", "createAt");

-- AddForeignKey
ALTER TABLE "market_pictures" ADD CONSTRAINT "market_pictures_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "market_pictures" ADD CONSTRAINT "market_pictures_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "market_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;
