-- Add XorPay payment channels, subscription source, and sponsor order support
ALTER TYPE "SubscriptionSource" ADD VALUE IF NOT EXISTS 'XORPAY';
ALTER TYPE "PaymentChannel" ADD VALUE IF NOT EXISTS 'XORPAY_WECHAT';
ALTER TYPE "PaymentChannel" ADD VALUE IF NOT EXISTS 'XORPAY_ALIPAY';

ALTER TABLE "PaymentOrder"
  ALTER COLUMN "planId" DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS "purpose" TEXT NOT NULL DEFAULT 'SUBSCRIPTION',
  ADD COLUMN IF NOT EXISTS "xorpayAoid" TEXT,
  ADD COLUMN IF NOT EXISTS "xorpayStatus" TEXT,
  ADD COLUMN IF NOT EXISTS "sponsorMessage" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "PaymentOrder_xorpayAoid_key" ON "PaymentOrder"("xorpayAoid");
CREATE INDEX IF NOT EXISTS "PaymentOrder_purpose_createdAt_idx" ON "PaymentOrder"("purpose", "createdAt");
