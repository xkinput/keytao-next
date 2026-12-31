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

-- CreateIndex
CREATE INDEX "scheme_packages_userId_kind_status_idx" ON "scheme_packages"("userId", "kind", "status");

-- AddForeignKey
ALTER TABLE "user_input_memories"
ADD CONSTRAINT "user_input_memories_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Ensure account deletion cascades PaymentOrder rows instead of blocking on RESTRICT
ALTER TABLE "PaymentOrder" DROP CONSTRAINT IF EXISTS "PaymentOrder_userId_fkey";
ALTER TABLE "PaymentOrder"
ADD CONSTRAINT "PaymentOrder_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
