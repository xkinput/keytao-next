-- CreateTable
CREATE TABLE "ai_usage_client_daily" (
    "userId" INTEGER NOT NULL,
    "dateKey" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "wordCommits" INTEGER NOT NULL DEFAULT 0,
    "aiShownCount" INTEGER NOT NULL DEFAULT 0,
    "aiAcceptedCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ai_usage_client_daily_pkey" PRIMARY KEY ("userId","dateKey","platform","version")
);

-- CreateIndex
CREATE INDEX "ai_usage_client_daily_dateKey_idx" ON "ai_usage_client_daily"("dateKey");

-- AddForeignKey
ALTER TABLE "ai_usage_client_daily" ADD CONSTRAINT "ai_usage_client_daily_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
