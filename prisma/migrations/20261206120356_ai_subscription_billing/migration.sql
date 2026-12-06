-- CreateEnum
CREATE TYPE "SubscriptionTier" AS ENUM ('free', 'trial', 'lite', 'pro', 'max');

-- CreateEnum
CREATE TYPE "BillingCycle" AS ENUM ('trial', 'monthly', 'yearly');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIAL', 'ACTIVE', 'EXPIRED', 'CANCELED', 'REVOKED');

-- CreateEnum
CREATE TYPE "SubscriptionSource" AS ENUM ('TRIAL', 'LANTU', 'AFDIAN', 'MANUAL_QR', 'REDEEM_CODE', 'APPLE_IAP', 'GOOGLE_PLAY', 'ADMIN_GRANT');

-- CreateEnum
CREATE TYPE "PaymentChannel" AS ENUM ('LANTU_WECHAT', 'LANTU_ALIPAY', 'AFDIAN', 'MANUAL_QR', 'REDEEM_CODE', 'APPLE_IAP', 'GOOGLE_PLAY');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'PAID', 'FAILED', 'CANCELED', 'REFUNDED');

-- CreateTable
CREATE TABLE "SubscriptionPlan" (
    "id" SERIAL NOT NULL,
    "slug" TEXT NOT NULL,
    "tier" "SubscriptionTier" NOT NULL,
    "name" TEXT NOT NULL,
    "billingCycle" "BillingCycle" NOT NULL,
    "priceFen" INTEGER NOT NULL,
    "durationDays" INTEGER NOT NULL,
    "dailyPredictLimit" INTEGER NOT NULL,
    "monthlyPredictLimit" INTEGER NOT NULL,
    "dailyTransformLimit" INTEGER NOT NULL,
    "monthlyTransformLimit" INTEGER NOT NULL,
    "appleProductId" TEXT,
    "googleProductId" TEXT,
    "featured" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SubscriptionPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserSubscription" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "planId" INTEGER,
    "tier" "SubscriptionTier" NOT NULL,
    "status" "SubscriptionStatus" NOT NULL,
    "source" "SubscriptionSource" NOT NULL,
    "trialClaimedAt" TIMESTAMP(3),
    "startsAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "bonusPredictBalance" INTEGER NOT NULL DEFAULT 0,
    "bonusTransformBalance" INTEGER NOT NULL DEFAULT 0,
    "externalSubId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentOrder" (
    "id" SERIAL NOT NULL,
    "orderNo" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "planId" INTEGER NOT NULL,
    "channel" "PaymentChannel" NOT NULL,
    "amountFen" INTEGER NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "providerTradeNo" TEXT,
    "checkoutUrl" TEXT,
    "qrCodeUrl" TEXT,
    "payerNote" TEXT,
    "paidAt" TIMESTAMP(3),
    "rawMetadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RedemptionCode" (
    "id" SERIAL NOT NULL,
    "codeHash" TEXT NOT NULL,
    "codePreview" TEXT NOT NULL,
    "planId" INTEGER,
    "durationDays" INTEGER NOT NULL,
    "bonusPredict" INTEGER NOT NULL DEFAULT 0,
    "bonusTransform" INTEGER NOT NULL DEFAULT 0,
    "usedByUserId" INTEGER,
    "usedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "note" TEXT,
    "createdByUserId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RedemptionCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiUsageDaily" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "dateKey" TEXT NOT NULL,
    "predictCount" INTEGER NOT NULL DEFAULT 0,
    "transformCount" INTEGER NOT NULL DEFAULT 0,
    "trialPredictCount" INTEGER NOT NULL DEFAULT 0,
    "trialTransformCount" INTEGER NOT NULL DEFAULT 0,
    "predictPromptTokens" INTEGER NOT NULL DEFAULT 0,
    "predictCompletionTokens" INTEGER NOT NULL DEFAULT 0,
    "transformPromptTokens" INTEGER NOT NULL DEFAULT 0,
    "transformCompletionTokens" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiUsageDaily_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SubscriptionPlan_slug_key" ON "SubscriptionPlan"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "SubscriptionPlan_appleProductId_key" ON "SubscriptionPlan"("appleProductId");

-- CreateIndex
CREATE UNIQUE INDEX "SubscriptionPlan_googleProductId_key" ON "SubscriptionPlan"("googleProductId");

-- CreateIndex
CREATE INDEX "SubscriptionPlan_enabled_sortOrder_idx" ON "SubscriptionPlan"("enabled", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "UserSubscription_userId_key" ON "UserSubscription"("userId");

-- CreateIndex
CREATE INDEX "UserSubscription_source_externalSubId_idx" ON "UserSubscription"("source", "externalSubId");

-- CreateIndex
CREATE INDEX "UserSubscription_planId_idx" ON "UserSubscription"("planId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentOrder_orderNo_key" ON "PaymentOrder"("orderNo");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentOrder_providerTradeNo_key" ON "PaymentOrder"("providerTradeNo");

-- CreateIndex
CREATE INDEX "PaymentOrder_userId_createdAt_idx" ON "PaymentOrder"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentOrder_planId_idx" ON "PaymentOrder"("planId");

-- CreateIndex
CREATE UNIQUE INDEX "RedemptionCode_codeHash_key" ON "RedemptionCode"("codeHash");

-- CreateIndex
CREATE INDEX "RedemptionCode_usedByUserId_idx" ON "RedemptionCode"("usedByUserId");

-- CreateIndex
CREATE INDEX "RedemptionCode_planId_idx" ON "RedemptionCode"("planId");

-- CreateIndex
CREATE INDEX "AiUsageDaily_dateKey_idx" ON "AiUsageDaily"("dateKey");

-- CreateIndex
CREATE UNIQUE INDEX "AiUsageDaily_userId_dateKey_key" ON "AiUsageDaily"("userId", "dateKey");

-- AddForeignKey
ALTER TABLE "UserSubscription" ADD CONSTRAINT "UserSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserSubscription" ADD CONSTRAINT "UserSubscription_planId_fkey" FOREIGN KEY ("planId") REFERENCES "SubscriptionPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentOrder" ADD CONSTRAINT "PaymentOrder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentOrder" ADD CONSTRAINT "PaymentOrder_planId_fkey" FOREIGN KEY ("planId") REFERENCES "SubscriptionPlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RedemptionCode" ADD CONSTRAINT "RedemptionCode_planId_fkey" FOREIGN KEY ("planId") REFERENCES "SubscriptionPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RedemptionCode" ADD CONSTRAINT "RedemptionCode_usedByUserId_fkey" FOREIGN KEY ("usedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiUsageDaily" ADD CONSTRAINT "AiUsageDaily_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
