-- AlterTable
ALTER TABLE "users" ADD COLUMN     "recordGithubContribution" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "api_keys" ADD COLUMN     "disabledReason" TEXT,
ADD COLUMN     "enabledAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "sponsors" ADD COLUMN IF NOT EXISTS "userId" INTEGER;

-- CreateTable
CREATE TABLE "rate_limit_buckets" (
    "key" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "rate_limit_buckets_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "rate_limit_buckets_windowStart_idx" ON "rate_limit_buckets"("windowStart");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "sponsors_userId_idx" ON "sponsors"("userId");

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'sponsors_userId_fkey' AND conrelid = '"sponsors"'::regclass
  ) THEN
    ALTER TABLE "sponsors" ADD CONSTRAINT "sponsors_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END;
$$;
