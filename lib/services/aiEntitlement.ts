import { randomBytes } from 'crypto'
import type { Prisma, SubscriptionSource, SubscriptionTier } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { billingChannels } from './billingChannels'
import { storeAccountTokens } from './storeBilling'
import { getUserAdoptionSummary } from './aiAdoptionMetrics'

const DAY = 86_400_000
const SHANGHAI_OFFSET = 8 * 3_600_000
const TRIAL = { durationDays: 3, dailyPredictLimit: 150, monthlyPredictLimit: 300, dailyTransformLimit: 10, monthlyTransformLimit: 20 }
const TIERS = [
  { tier: 'lite', name: 'Lite', monthly: 600, yearly: 4900, dailyPredictLimit: 300, monthlyPredictLimit: 6000, dailyTransformLimit: 35, monthlyTransformLimit: 500 },
  { tier: 'pro', name: 'Pro', monthly: 1200, yearly: 9900, dailyPredictLimit: 1200, monthlyPredictLimit: 25000, dailyTransformLimit: 130, monthlyTransformLimit: 2000 },
  { tier: 'max', name: 'Max', monthly: 2500, yearly: 19900, dailyPredictLimit: 3500, monthlyPredictLimit: 80000, dailyTransformLimit: 400, monthlyTransformLimit: 6500 },
] as const

const defaultPlans: Prisma.SubscriptionPlanCreateManyInput[] = [
  { slug: 'trial', tier: 'trial', billingCycle: 'trial', name: 'Trial', priceFen: 0, ...TRIAL },
  ...TIERS.flatMap(({ tier, monthly, yearly, ...limits }, index) =>
    (['monthly', 'yearly'] as const).map((billingCycle, cycle) => ({
      ...limits, tier, billingCycle, slug: `${tier}_${billingCycle}`,
      priceFen: billingCycle === 'monthly' ? monthly : yearly,
      durationDays: billingCycle === 'monthly' ? 30 : 365,
      featured: tier === 'pro', sortOrder: 1 + index * 2 + cycle,
    })),
  ),
]

let seeding: Promise<unknown> | undefined
export function ensureDefaultSubscriptionPlans() {
  return seeding ??= prisma.subscriptionPlan.createMany({ data: defaultPlans, skipDuplicates: true })
    .catch(error => { seeding = undefined; throw error })
}

type Tx = Prisma.TransactionClient
export type AiKind = 'predict' | 'transform'

export async function lockAiAccount(tx: Tx, userId: number) {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`
}

export function aiCalendar(now: Date) {
  const local = new Date(now.getTime() + SHANGHAI_OFFSET)
  return {
    dateKey: local.toISOString().slice(0, 10),
    monthKey: local.toISOString().slice(0, 7),
    resetAt: new Date(Math.floor(local.getTime() / DAY) * DAY + DAY - SHANGHAI_OFFSET),
    monthResetAt: new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1) - SHANGHAI_OFFSET),
  }
}

export function isActiveSubscription(subscription: { status: string; startsAt: Date; expiresAt: Date | null } | null, now: Date) {
  return subscription && ['TRIAL', 'ACTIVE'].includes(subscription.status)
    && subscription.startsAt <= now && (!subscription.expiresAt || subscription.expiresAt > now)
}

interface UsageRollupRow {
  todayPredict: number
  todayTransform: number
  trialTodayPredict: number
  trialTodayTransform: number
  monthPredict: number
  monthTransform: number
  trialMonthPredict: number
  trialMonthTransform: number
  trialTotalPredict: number
  trialTotalTransform: number
  globalPredict: number
  globalTransform: number
}

async function fetchUsageRollup(
  db: Tx,
  userId: number,
  dateKey: string,
  monthKey: string,
  trialKey: string | null,
): Promise<UsageRollupRow> {
  const monthPrefix = `${monthKey}%`
  const rows = await db.$queryRaw<UsageRollupRow[]>`
    SELECT
      COALESCE(SUM(CASE WHEN "userId" = ${userId} AND "dateKey" = ${dateKey} THEN "predictCount" ELSE 0 END), 0)::int AS "todayPredict",
      COALESCE(SUM(CASE WHEN "userId" = ${userId} AND "dateKey" = ${dateKey} THEN "transformCount" ELSE 0 END), 0)::int AS "todayTransform",
      COALESCE(SUM(CASE WHEN "userId" = ${userId} AND "dateKey" = ${dateKey} THEN "trialPredictCount" ELSE 0 END), 0)::int AS "trialTodayPredict",
      COALESCE(SUM(CASE WHEN "userId" = ${userId} AND "dateKey" = ${dateKey} THEN "trialTransformCount" ELSE 0 END), 0)::int AS "trialTodayTransform",
      COALESCE(SUM(CASE WHEN "userId" = ${userId} AND "dateKey" LIKE ${monthPrefix} THEN "predictCount" ELSE 0 END), 0)::int AS "monthPredict",
      COALESCE(SUM(CASE WHEN "userId" = ${userId} AND "dateKey" LIKE ${monthPrefix} THEN "transformCount" ELSE 0 END), 0)::int AS "monthTransform",
      COALESCE(SUM(CASE WHEN "userId" = ${userId} AND "dateKey" LIKE ${monthPrefix} THEN "trialPredictCount" ELSE 0 END), 0)::int AS "trialMonthPredict",
      COALESCE(SUM(CASE WHEN "userId" = ${userId} AND "dateKey" LIKE ${monthPrefix} THEN "trialTransformCount" ELSE 0 END), 0)::int AS "trialMonthTransform",
      COALESCE(SUM(CASE WHEN "userId" = ${userId} AND ${trialKey}::text IS NOT NULL AND "dateKey" >= ${trialKey}::text THEN "trialPredictCount" ELSE 0 END), 0)::int AS "trialTotalPredict",
      COALESCE(SUM(CASE WHEN "userId" = ${userId} AND ${trialKey}::text IS NOT NULL AND "dateKey" >= ${trialKey}::text THEN "trialTransformCount" ELSE 0 END), 0)::int AS "trialTotalTransform",
      COALESCE(SUM(CASE WHEN "dateKey" = ${dateKey} THEN "predictCount" ELSE 0 END), 0)::int AS "globalPredict",
      COALESCE(SUM(CASE WHEN "dateKey" = ${dateKey} THEN "transformCount" ELSE 0 END), 0)::int AS "globalTransform"
    FROM "AiUsageDaily"
    WHERE "dateKey" = ${dateKey} OR "userId" = ${userId}
  `
  return rows[0] ?? {
    todayPredict: 0,
    todayTransform: 0,
    trialTodayPredict: 0,
    trialTodayTransform: 0,
    monthPredict: 0,
    monthTransform: 0,
    trialMonthPredict: 0,
    trialMonthTransform: 0,
    trialTotalPredict: 0,
    trialTotalTransform: 0,
    globalPredict: 0,
    globalTransform: 0,
  }
}

async function snapshotWithGlobal(db: Tx, userId: number, now: Date) {
  const period = aiCalendar(now)
  const subscription = await db.userSubscription.findUnique({ where: { userId }, include: { plan: true } })
  const current = isActiveSubscription(subscription, now) ? subscription : null
  const plan = current?.plan
  const trialWindowStart = current?.tier === 'trial' ? current.startsAt : subscription?.trialClaimedAt ?? null
  const trialKey = trialWindowStart ? aiCalendar(trialWindowStart).dateKey : null
  const rollup = await fetchUsageRollup(db, userId, period.dateKey, period.monthKey, trialKey)
  const today = { predict: rollup.todayPredict, transform: rollup.todayTransform }
  const trialToday = { predict: rollup.trialTodayPredict, transform: rollup.trialTodayTransform }
  const monthUsage = { predict: rollup.monthPredict, transform: rollup.monthTransform }
  const trialMonth = { predict: rollup.trialMonthPredict, transform: rollup.trialMonthTransform }
  const trialTotal = { predict: rollup.trialTotalPredict, transform: rollup.trialTotalTransform }
  const quotaToday = current?.tier === 'trial'
    ? trialToday
    : { predict: Math.max(0, today.predict - trialToday.predict), transform: Math.max(0, today.transform - trialToday.transform) }
  const quotaTotal = current?.tier === 'trial'
    ? trialTotal
    : { predict: Math.max(0, monthUsage.predict - trialMonth.predict), transform: Math.max(0, monthUsage.transform - trialMonth.transform) }
  const limits = {
    dailyPredict: plan?.dailyPredictLimit ?? 0, monthlyPredict: plan?.monthlyPredictLimit ?? 0,
    dailyTransform: plan?.dailyTransformLimit ?? 0, monthlyTransform: plan?.monthlyTransformLimit ?? 0,
  }
  const hasPaidPlan = Boolean(subscription && ['lite', 'pro', 'max'].includes(subscription.tier))
  const trialExpired = !current && subscription?.status === 'TRIAL' && Boolean(subscription.trialClaimedAt)
  const paidExpired = !current && hasPaidPlan && subscription?.status !== 'REVOKED'
    && Boolean(subscription?.expiresAt && subscription.expiresAt <= now)
  const bonusPredict = subscription?.bonusPredictBalance ?? 0
  const bonusTransform = subscription?.bonusTransformBalance ?? 0
  const bonusPredictUsed = subscription?.bonusPredictUsed ?? 0
  const bonusTransformUsed = subscription?.bonusTransformUsed ?? 0
  return {
    globalToday: { predict: rollup.globalPredict, transform: rollup.globalTransform },
    state: {
      isUnlimited: false,
      tier: current?.tier ?? 'free' as const,
      planSlug: plan?.slug ?? null,
      planName: plan?.name ?? null,
      status: current?.status ?? (paidExpired ? 'EXPIRED' : 'NONE'),
      startsAt: current?.startsAt ?? null,
      expiresAt: current?.expiresAt ?? null,
      daysRemaining: current?.expiresAt ? Math.max(0, Math.ceil((current.expiresAt.getTime() - now.getTime()) / DAY)) : 0,
      canClaimTrial: !current && !subscription?.trialClaimedAt,
      hasUsedTrial: Boolean(subscription?.trialClaimedAt),
      trialClaimedAt: subscription?.trialClaimedAt ?? null,
      trialExpired,
      trialDays: TRIAL.durationDays, trialPredictTotal: TRIAL.monthlyPredictLimit, trialTransformTotal: TRIAL.monthlyTransformLimit,
      usage: {
        today, month: monthUsage, trialTotal, limits,
        remaining: {
          dailyPredict: Math.max(0, limits.dailyPredict - quotaToday.predict),
          dailyTransform: Math.max(0, limits.dailyTransform - quotaToday.transform),
          monthlyPredict: Math.max(0, limits.monthlyPredict - quotaTotal.predict),
          monthlyTransform: Math.max(0, limits.monthlyTransform - quotaTotal.transform),
        },
        bonus: {
          predict: bonusPredict,
          transform: bonusTransform,
          predictUsed: bonusPredictUsed,
          transformUsed: bonusTransformUsed,
          predictTotal: bonusPredict + bonusPredictUsed,
          transformTotal: bonusTransform + bonusTransformUsed,
        },
        resetAt: period.resetAt,
      },
    },
  }
}

async function snapshot(db: Tx, userId: number, now: Date) {
  return (await snapshotWithGlobal(db, userId, now)).state
}

export async function getUserAiEntitlement(userId: number) {
  await ensureDefaultSubscriptionPlans()
  const now = new Date()
  const [state, adoption, plans] = await Promise.all([
    snapshot(prisma, userId, now),
    getUserAdoptionSummary(userId, now),
    prisma.subscriptionPlan.findMany({ where: { enabled: true, tier: { in: ['lite', 'pro', 'max'] } }, orderBy: { sortOrder: 'asc' } }),
  ])
  return { ...state, adoption, plans, channels: billingChannels(), storeAccountTokens: storeAccountTokens(userId) }
}

export async function claimFreeTrial(userId: number) {
  await ensureDefaultSubscriptionPlans()
  return prisma.$transaction(async tx => {
    await lockAiAccount(tx, userId)
    const now = new Date()
    const state = await snapshot(tx, userId, now)
    if (!state.canClaimTrial) return false
    const plan = await tx.subscriptionPlan.findUniqueOrThrow({ where: { slug: 'trial' } })
    const expiresAt = new Date(now.getTime() + plan.durationDays * DAY)
    const data = {
      planId: plan.id, tier: 'trial' as const, status: 'TRIAL' as const, source: 'TRIAL' as const,
      trialClaimedAt: now, startsAt: now, expiresAt,
      externalSubId: null,
    }
    await tx.userSubscription.upsert({ where: { userId }, create: { userId, ...data }, update: data })
    await tx.paymentOrder.create({
      data: {
        orderNo: 'TR' + randomBytes(12).toString('hex').toUpperCase(),
        userId,
        purpose: 'TRIAL',
        planId: plan.id,
        channel: 'TRIAL',
        amountFen: 0,
        status: 'PAID',
        paidAt: now,
        payerNote: `用户自助领取 ${plan.durationDays} 天免费体验（${plan.monthlyPredictLimit} 次联想 + ${plan.monthlyTransformLimit} 次润色）`,
        rawMetadata: {
          action: 'trial_claim',
          planSlug: plan.slug,
          durationDays: plan.durationDays,
          expiresAt: expiresAt.toISOString(),
        },
      },
    })
    return true
  })
}

export type QuotaConsumeSource = 'trial' | 'plan' | 'bonus'

type QuotaResult = { allowed: true; dateKey: string; source: QuotaConsumeSource; dailyLimit?: number } | {
  allowed: false
  status: 403 | 429 | 503
  body: {
    error: string
    code:
      | 'TRIAL_AVAILABLE'
      | 'TRIAL_EXHAUSTED'
      | 'TRIAL_EXPIRED'
      | 'SUBSCRIPTION_REQUIRED'
      | 'DAILY_QUOTA_EXCEEDED'
      | 'MONTHLY_QUOTA_EXCEEDED'
      | 'GLOBAL_BUDGET_EXCEEDED'
    resetAt?: Date
    canClaimTrial?: boolean
  }
}

export function globalDailyCap(kind: AiKind) {
  const raw = kind === 'predict'
    ? process.env.AI_GLOBAL_DAILY_PREDICT_CAP
    : process.env.AI_GLOBAL_DAILY_TRANSFORM_CAP
  const parsed = Number(raw?.trim() ?? '')
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 10_000_000) return parsed
  return kind === 'predict' ? 50_000 : 5_000
}

function evaluateQuotaEligibility(
  state: Awaited<ReturnType<typeof snapshot>>,
  globalUsed: number,
  kind: AiKind,
  period: ReturnType<typeof aiCalendar>,
): { allowed: true; source: QuotaConsumeSource } | Extract<QuotaResult, { allowed: false }> {
  const { remaining, bonus } = state.usage
  const predict = kind === 'predict'
  if (globalUsed >= globalDailyCap(kind)) {
    return {
      allowed: false,
      status: 503,
      body: {
        error: '今日全站 AI 调用已达到安全预算上限，请明日再试',
        code: 'GLOBAL_BUDGET_EXCEEDED',
        resetAt: period.resetAt,
      },
    }
  }
  const daily = predict ? remaining.dailyPredict : remaining.dailyTransform
  const monthly = predict ? remaining.monthlyPredict : remaining.monthlyTransform
  const planQuota = daily > 0 && monthly > 0
  if (planQuota) {
    return { allowed: true, source: state.tier === 'trial' ? 'trial' : 'plan' }
  }
  if (bonus[kind] > 0) {
    return { allowed: true, source: 'bonus' }
  }
  if (state.tier === 'free') {
    const code = state.canClaimTrial
      ? 'TRIAL_AVAILABLE'
      : state.trialExpired
        ? 'TRIAL_EXPIRED'
        : 'SUBSCRIPTION_REQUIRED'
    const error = state.canClaimTrial
      ? '请先领取试用'
      : state.trialExpired
        ? '3 天免费体验已结束'
        : '需要 AI 订阅'
    return { allowed: false, status: 403, body: { error, code, canClaimTrial: state.canClaimTrial } }
  }
  const isTrialTotal = daily > 0 && state.tier === 'trial'
  return {
    allowed: false,
    status: 429,
    body: {
      error: isTrialTotal ? '体验用量已用完' : daily ? '已达到 AI 总额度' : '已达到每日 AI 额度',
      code: isTrialTotal ? 'TRIAL_EXHAUSTED' : daily ? 'MONTHLY_QUOTA_EXCEEDED' : 'DAILY_QUOTA_EXCEEDED',
      resetAt: daily ? (state.tier === 'trial' ? state.expiresAt ?? period.monthResetAt : period.monthResetAt) : period.resetAt,
    },
  }
}

async function consumeQuotaInTx(tx: Tx, userId: number, kind: AiKind, now: Date): Promise<QuotaResult> {
  await lockAiAccount(tx, userId)
  const period = aiCalendar(now)
  const predict = kind === 'predict'
  const { state, globalToday } = await snapshotWithGlobal(tx, userId, now)
  const globalUsed = predict ? globalToday.predict : globalToday.transform
  const decision = evaluateQuotaEligibility(state, globalUsed, kind, period)
  if (!decision.allowed) return decision

  const { source } = decision
  const count = predict ? 'predictCount' : 'transformCount'
  const trialCount = predict ? 'trialPredictCount' : 'trialTransformCount'
  const { dateKey } = period
  if (source === 'bonus') {
    const balance = predict ? 'bonusPredictBalance' : 'bonusTransformBalance'
    const used = predict ? 'bonusPredictUsed' : 'bonusTransformUsed'
    await tx.userSubscription.update({
      where: { userId },
      data: { [balance]: { decrement: 1 }, [used]: { increment: 1 } },
    })
  } else {
    const isTrial = source === 'trial'
    await tx.aiUsageDaily.upsert({
      where: { userId_dateKey: { userId, dateKey } },
      create: { userId, dateKey, [count]: 1, ...(isTrial && { [trialCount]: 1 }) },
      update: { [count]: { increment: 1 }, ...(isTrial && { [trialCount]: { increment: 1 } }) },
    })
  }
  return { allowed: true, dateKey, source }
}

/**
 * Fast read-only eligibility check (no row lock or write transaction) used by
 * two-phase prediction preparation before calling the upstream LLM.
 */
export async function checkAiQuotaAvailable(userId: number, kind: AiKind): Promise<QuotaResult> {
  const now = new Date()
  const period = aiCalendar(now)
  const predict = kind === 'predict'
  const { state, globalToday } = await snapshotWithGlobal(prisma, userId, now)
  const globalUsed = predict ? globalToday.predict : globalToday.transform
  const decision = evaluateQuotaEligibility(state, globalUsed, kind, period)
  if (!decision.allowed) return decision
  const dailyLimit = predict ? state.usage.limits.dailyPredict : state.usage.limits.dailyTransform
  return { allowed: true, dateKey: period.dateKey, source: decision.source, dailyLimit }
}

export async function checkAndConsumeAiQuota(userId: number, kind: AiKind): Promise<QuotaResult> {
  return prisma.$transaction(
    tx => consumeQuotaInTx(tx, userId, kind, new Date()),
    { maxWait: 4_000, timeout: 8_000 },
  )
}

export type ClaimQuotaResult =
  | { status: 'ok'; dateKey: string; source: QuotaConsumeSource }
  | { status: 'replay' }
  | { status: 'denied'; result: Extract<QuotaResult, { allowed: false }> }

/**
 * Atomically marks a sealed prediction claim `jti` as single-use and deducts
 * 1 predict quota inside the same database transaction.
 */
export async function claimAiPredictionQuota(userId: number, jti: string): Promise<ClaimQuotaResult> {
  const claimKey = `ai:claim:${jti}`
  return prisma.$transaction(async tx => {
    const now = new Date()
    const inserted = await tx.$queryRaw<{ key: string }[]>`
      INSERT INTO "rate_limit_buckets" ("key", "windowStart", "count")
      VALUES (${claimKey}, ${now}, 1)
      ON CONFLICT ("key") DO NOTHING
      RETURNING "key"
    `
    if (inserted.length === 0) {
      return { status: 'replay' }
    }
    const quota = await consumeQuotaInTx(tx, userId, 'predict', now)
    if (!quota.allowed) {
      await tx.$executeRaw`DELETE FROM "rate_limit_buckets" WHERE "key" = ${claimKey}`
      return { status: 'denied', result: quota }
    }
    return { status: 'ok', dateKey: quota.dateKey, source: quota.source }
  }, { maxWait: 4_000, timeout: 8_000 })
}

export async function refundAiQuota(userId: number, kind: AiKind, dateKey: string, source: QuotaConsumeSource) {
  await prisma.$transaction(async tx => {
    await lockAiAccount(tx, userId)
    const predict = kind === 'predict'
    if (source === 'bonus') {
      const sub = await tx.userSubscription.findUnique({
        where: { userId },
        select: { bonusPredictUsed: true, bonusTransformUsed: true },
      })
      const balance = predict ? 'bonusPredictBalance' : 'bonusTransformBalance'
      const usedField = predict ? 'bonusPredictUsed' : 'bonusTransformUsed'
      const nextUsed = Math.max(0, (sub?.[usedField] ?? 0) - 1)
      await tx.userSubscription.updateMany({
        where: { userId },
        data: { [balance]: { increment: 1 }, [usedField]: nextUsed },
      })
      return
    }
    const row = await tx.aiUsageDaily.findUnique({ where: { userId_dateKey: { userId, dateKey } } })
    if (!row) return
    const countField = predict ? 'predictCount' : 'transformCount'
    const trialField = predict ? 'trialPredictCount' : 'trialTransformCount'
    const nextCount = Math.max(0, row[countField] - 1)
    const nextTrial = source === 'trial' ? Math.max(0, row[trialField] - 1) : row[trialField]
    await tx.aiUsageDaily.update({
      where: { userId_dateKey: { userId, dateKey } },
      data: { [countField]: nextCount, ...(source === 'trial' && { [trialField]: nextTrial }) },
    })
  }).catch(() => undefined)
}

export async function recordAiUsageTokens(userId: number, kind: AiKind, promptTokens: unknown, completionTokens: unknown, dateKey = aiCalendar(new Date()).dateKey) {
  const tokens = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2_147_483_647 ? value : 0
  const prompt = tokens(promptTokens)
  const completion = tokens(completionTokens)
  if (!prompt && !completion) return
  await prisma.aiUsageDaily.upsert({
    where: { userId_dateKey: { userId, dateKey } },
    create: { userId, dateKey, [`${kind}PromptTokens`]: prompt, [`${kind}CompletionTokens`]: completion },
    update: { [`${kind}PromptTokens`]: { increment: prompt }, [`${kind}CompletionTokens`]: { increment: completion } },
  }).catch(() => undefined)
}

type Activation = {
  userId: number
  planId?: number | null
  durationDays?: number
  source: SubscriptionSource
  bonusPredict?: number
  bonusTransform?: number
  externalSubId?: string
}
const tierRank: Record<SubscriptionTier, number> = { free: 0, trial: 1, lite: 2, pro: 3, max: 4 }
const tierDailyFen: Record<SubscriptionTier, number> = { free: 0, trial: 0, lite: 600 / 30, pro: 1200 / 30, max: 2500 / 30 }

export async function activateSubscriptionForUser(input: Activation, tx?: Tx) {
  if (!tx) return prisma.$transaction(db => activateSubscription(db, input))
  return activateSubscription(tx, input)
}

function proratedExpiry(now: Date, paid: { tier: SubscriptionTier; expiresAt: Date | null }, plan: { tier: SubscriptionTier }, days: number) {
  if (!paid.expiresAt) return null
  const remainingMs = Math.max(0, paid.expiresAt.getTime() - now.getTime())
  const addedMs = days * DAY
  if (paid.tier === plan.tier) {
    return new Date(paid.expiresAt.getTime() + addedMs)
  }
  const currentRate = tierDailyFen[paid.tier] || 1
  const nextRate = tierDailyFen[plan.tier] || 1
  if (tierRank[plan.tier] > tierRank[paid.tier]) {
    // Upgrade: convert remaining lower-tier time into equivalent higher-tier time by price ratio.
    const convertedRemainingMs = Math.floor(remainingMs * (currentRate / nextRate))
    return new Date(now.getTime() + convertedRemainingMs + addedMs)
  }
  // Keep higher tier: convert newly purchased lower-tier duration into equivalent higher-tier time.
  const convertedAddedMs = Math.max(DAY, Math.floor(addedMs * (nextRate / currentRate)))
  return new Date(paid.expiresAt.getTime() + convertedAddedMs)
}

async function activateSubscription(tx: Tx, input: Activation) {
  const { userId, planId, source, externalSubId, bonusPredict = 0, bonusTransform = 0 } = input
  await lockAiAccount(tx, userId)
  const now = new Date()
  const existing = await tx.userSubscription.findUnique({ where: { userId } })
  const plan = planId ? await tx.subscriptionPlan.findUniqueOrThrow({ where: { id: planId } }) : null
  if (plan && tierRank[plan.tier] < tierRank.lite) throw new Error('Invalid paid plan')
  const current = isActiveSubscription(existing, now) ? existing : null
  const paid = current?.status === 'ACTIVE' ? current : null
  const keep = plan && paid && tierRank[paid.tier] > tierRank[plan.tier]
  const days = input.durationDays ?? plan?.durationDays ?? 0
  if (plan && (!Number.isInteger(days) || days < 1)) throw new Error('Invalid subscription duration')
  const data = plan ? {
    tier: keep ? paid.tier : plan.tier,
    planId: keep ? paid.planId : plan.id,
    status: 'ACTIVE' as const,
    source: keep ? paid.source : source,
    startsAt: paid?.startsAt ?? now,
    expiresAt: paid ? proratedExpiry(now, paid, plan, days) : new Date(now.getTime() + days * DAY),
    externalSubId: keep ? paid.externalSubId : externalSubId ?? null,
  } : {}
  const resetPredictUsed = bonusPredict > 0 && (existing?.bonusPredictBalance ?? 0) === 0
  const resetTransformUsed = bonusTransform > 0 && (existing?.bonusTransformBalance ?? 0) === 0
  return tx.userSubscription.upsert({
    where: { userId },
    create: {
      userId, tier: 'free', status: 'EXPIRED', source, startsAt: now, ...data,
      bonusPredictBalance: bonusPredict, bonusTransformBalance: bonusTransform,
      bonusPredictUsed: 0, bonusTransformUsed: 0,
    },
    update: {
      ...data,
      bonusPredictBalance: { increment: bonusPredict },
      bonusTransformBalance: { increment: bonusTransform },
      ...(resetPredictUsed ? { bonusPredictUsed: 0 } : {}),
      ...(resetTransformUsed ? { bonusTransformUsed: 0 } : {}),
    },
  })
}
