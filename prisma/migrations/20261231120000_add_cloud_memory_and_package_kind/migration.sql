-- CreateEnum
CREATE TYPE "SchemePackageKind" AS ENUM ('scheme', 'theme', 'keyboard');

-- AlterTable
ALTER TABLE "scheme_packages"
ADD COLUMN "kind" "SchemePackageKind" NOT NULL DEFAULT 'scheme';

-- CreateTable
CREATE TABLE "user_input_memories" (
    "userId" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "count" INTEGER NOT NULL DEFAULT 0,
    "bytes" INTEGER NOT NULL DEFAULT 0,
    "content" BYTEA,
    "updatedAt" TIMESTAMP(3),
    "clearedAt" TIMESTAMP(3),

    CONSTRAINT "user_input_memories_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "storage_deletions" (
    "storageKey" TEXT NOT NULL,
    "deleteAfter" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "storage_deletions_pkey" PRIMARY KEY ("storageKey")
);

-- CreateIndex
CREATE INDEX "scheme_packages_userId_kind_status_idx" ON "scheme_packages"("userId", "kind", "status");

-- CreateIndex
CREATE INDEX "storage_deletions_deleteAfter_idx" ON "storage_deletions"("deleteAfter");

-- AddForeignKey
ALTER TABLE "user_input_memories"
ADD CONSTRAINT "user_input_memories_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
