-- The seed only inserts missing plans, so existing rows need their new limits here.
UPDATE "SubscriptionPlan" SET "dailyTransformLimit" = 35, "monthlyTransformLimit" = 500, "updatedAt" = CURRENT_TIMESTAMP
WHERE "tier" = 'lite' AND "billingCycle" IN ('monthly', 'yearly');
UPDATE "SubscriptionPlan" SET "dailyTransformLimit" = 130, "monthlyTransformLimit" = 2000, "updatedAt" = CURRENT_TIMESTAMP
WHERE "tier" = 'pro' AND "billingCycle" IN ('monthly', 'yearly');
UPDATE "SubscriptionPlan" SET "dailyTransformLimit" = 400, "monthlyTransformLimit" = 6500, "updatedAt" = CURRENT_TIMESTAMP
WHERE "tier" = 'max' AND "billingCycle" IN ('monthly', 'yearly');
