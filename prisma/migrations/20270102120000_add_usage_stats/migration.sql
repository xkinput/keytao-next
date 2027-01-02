-- CreateTable
CREATE TABLE "daily_metrics" (
    "dateKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "daily_metrics_pkey" PRIMARY KEY ("dateKey","kind","name")
);

-- CreateTable
CREATE TABLE "daily_visitors" (
    "dateKey" TEXT NOT NULL,
    "hash" TEXT NOT NULL,

    CONSTRAINT "daily_visitors_pkey" PRIMARY KEY ("dateKey","hash")
);

-- CreateIndex
CREATE INDEX "daily_metrics_kind_dateKey_idx" ON "daily_metrics"("kind", "dateKey");
