import { randomBytes } from 'node:crypto'
import type { Prisma, SubscriptionTier } from '@prisma/client'
import { checkAdminPermission, checkRootAdminPermission } from '@/lib/adminAuth'
import { prisma } from '@/lib/prisma'
import {
  aiCalendar,
  computeAiQuota,
  ensureDefaultSubscriptionPlans,
  fetchUserUsageRollup,
  getTrialWindowKey,
  isActiveSubscription,
  lockAiAccount,
} from './aiEntitlement'
import type { AiQuotaSubscriptionInput } from './aiQuota'
import { ADOPTION_SUM_FIELDS, getGlobalAdoptionOverview, summarizeAdoption } from './aiAdoptionMetrics'
import { billingJson, billingResponse } from './billingHttp'
import { BillingError, redemptionCodeHash } from './billingProviders'

const DAY = 86_400_000
const plans = ['free', 'trial', 'lite_monthly', 'lite_yearly', 'pro_monthly', 'pro_yearly', 'max_monthly', 'max_yearly']
const planName = { select: { slug: true, name: true } } as const
const planWithLimits = {
  select: {
    slug: true,
    name: true,
    dailyPredictLimit: true,
    monthlyPredictLimit: true,
    dailyTransformLimit: true,
    monthlyTransformLimit: true,
  },
} as const
export const subscriptionInclude = { plan: planWithLimits } as const
const identity = { select: { id: true, name: true, nickname: true, email: true } } as const
export const orderSelect = {
  orderNo: true, purpose: true, channel: true, status: true, amountFen: true,
  payerNote: true, sponsorMessage: true, xorpayAoid: true, xorpayStatus: true,
  providerTradeNo: true, createdAt: true, paidAt: true, user: identity, plan: planName,
} as const

export function billingAuditLog(action: string, details: Record<string, unknown>) {
  console.info('[billing-audit]', JSON.stringify({ ts: new Date().toISOString(), action, ...details }))
}

export function adminBilling(action: (adminId: number) => Promise<unknown>, request?: Request) {
  return billingResponse(async () => {
    const auth = await checkAdminPermission()
    if (!auth.authorized) return auth.response!
    if (request?.headers.get('sec-fetch-site') === 'cross-site') throw new BillingError('禁止跨站请求', 403)
    return billingJson(await action(auth.user!.id))
  })
}

export function adminRootBilling(action: (adminId: number) => Promise<unknown>, request?: Request) {
  return billingResponse(async () => {
    const auth = await checkRootAdminPermission()
    if (!auth.authorized) return auth.response!
    if (request?.headers.get('sec-fetch-site') === 'cross-site') throw new BillingError('禁止跨站请求', 403)
    return billingJson(await action(auth.user!.id))
  })
}

export function adminUserId(id: string) {
  if (!/^\d+$/.test(id)) throw new BillingError('无效的 ID')
  return integer(Number(id), 1, 2_147_483_647)
}

function integer(value: unknown, min = 0, max = 2_147_483_647) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new BillingError('整数参数超出允许范围')
  }
  return value
}

type Subscription = Prisma.UserSubscriptionGetPayload<{ include: typeof subscriptionInclude }>
export function subscriptionSummary(subscription: Subscription | null, _user: { id: number; roles: { value: string }[] }, now: Date) {
  const active = isActiveSubscription(subscription, now)
  const hasPaidPlan = Boolean(subscription && ['lite', 'pro', 'max'].includes(subscription.tier))
  const status = !subscription
    ? 'NONE'
    : active
      ? subscription.status
      : subscription.status === 'REVOKED'
        ? 'REVOKED'
        : hasPaidPlan
          ? 'EXPIRED'
          : 'NONE'
  const showDates = active || (hasPaidPlan && status === 'EXPIRED')
  return {
    tier: active || hasPaidPlan ? subscription?.tier ?? 'free' : 'free',
    planSlug: active || hasPaidPlan ? subscription?.plan?.slug ?? 'free' : 'free',
    planName: active || hasPaidPlan ? subscription?.plan?.name ?? '免费' : '免费',
    status,
    source: subscription?.source ?? null,
    startsAt: showDates ? subscription?.startsAt ?? null : null,
    expiresAt: showDates ? subscription?.expiresAt ?? null : null,
    hasUsedTrial: Boolean(subscription?.trialClaimedAt),
    trialClaimedAt: subscription?.trialClaimedAt ?? null,
    bonusPredictBalance: subscription?.bonusPredictBalance ?? 0,
    bonusTransformBalance: subscription?.bonusTransformBalance ?? 0,
    bonusPredictUsed: subscription?.bonusPredictUsed ?? 0,
    bonusTransformUsed: subscription?.bonusTransformUsed ?? 0,
    isUnlimited: false,
  }
}

const counts = { predictCount: true, transformCount: true } as const
const bonusCounts = { bonusPredictCount: true, bonusTransformCount: true } as const
const allCounts = { ...counts, ...bonusCounts } as const
const quotaCounts = { ...allCounts, trialPredictCount: true, trialTransformCount: true } as const
const tokenCounts = {
  predictPromptTokens: true, predictCompletionTokens: true,
  transformPromptTokens: true, transformCompletionTokens: true,
} as const
type Usage = Partial<Record<keyof typeof allCounts | keyof typeof tokenCounts, number | null>>
function usageTotals(row?: Usage | null) {
  const predictTokens = (row?.predictPromptTokens ?? 0) + (row?.predictCompletionTokens ?? 0)
  const transformTokens = (row?.transformPromptTokens ?? 0) + (row?.transformCompletionTokens ?? 0)
  return {
    predict: (row?.predictCount ?? 0) + (row?.bonusPredictCount ?? 0),
    transform: (row?.transformCount ?? 0) + (row?.bonusTransformCount ?? 0),
    predictTokens, transformTokens, tokens: predictTokens + transformTokens,
  }
}

function lifetimeCalls(planCount: number | null | undefined, bonusDailySum: number | null | undefined, bonusUsed: number | null | undefined) {
  return (planCount ?? 0) + Math.max(0, bonusUsed ?? 0, bonusDailySum ?? 0)
}

export async function adminUsageByUser(now: Date) {
  const { dateKey, monthKey } = aiCalendar(now)
  const [today, month, total, trialRows] = await Promise.all([
    prisma.aiUsageDaily.findMany({ where: { dateKey }, select: { userId: true, ...quotaCounts } }),
    prisma.aiUsageDaily.groupBy({ by: ['userId'], where: { dateKey: { startsWith: monthKey } }, _sum: quotaCounts }),
    prisma.aiUsageDaily.groupBy({ by: ['userId'], _sum: { ...allCounts, ...tokenCounts, ...ADOPTION_SUM_FIELDS } }),
    prisma.aiUsageDaily.findMany({
      where: { OR: [{ trialPredictCount: { gt: 0 } }, { trialTransformCount: { gt: 0 } }] },
      select: { userId: true, dateKey: true, trialPredictCount: true, trialTransformCount: true },
    }),
  ])
  const daily = new Map(today.map(row => [row.userId, {
    ...usageTotals(row),
    planPredict: row.predictCount,
    planTransform: row.transformCount,
    trialPredict: row.trialPredictCount,
    trialTransform: row.trialTransformCount,
  }]))
  const monthly = new Map(month.map(row => [row.userId, {
    ...usageTotals(row._sum),
    planPredict: row._sum.predictCount ?? 0,
    planTransform: row._sum.transformCount ?? 0,
    trialPredict: row._sum.trialPredictCount ?? 0,
    trialTransform: row._sum.trialTransformCount ?? 0,
  }]))
  const lifetime = new Map(total.map(row => [row.userId, {
    planPredict: row._sum.predictCount ?? 0,
    planTransform: row._sum.transformCount ?? 0,
    bonusPredict: row._sum.bonusPredictCount ?? 0,
    bonusTransform: row._sum.bonusTransformCount ?? 0,
    tokens: usageTotals(row._sum).tokens,
    adoption: summarizeAdoption(row._sum),
  }]))
  const trialByUser = new Map<number, Array<{ dateKey: string; trialPredictCount: number; trialTransformCount: number }>>()
  for (const row of trialRows) {
    const list = trialByUser.get(row.userId)
    if (list) list.push(row)
    else trialByUser.set(row.userId, [row])
  }
  return (userId: number, subscription?: AiQuotaSubscriptionInput | null) => {
    const d = daily.get(userId)
    const m = monthly.get(userId)
    const life = lifetime.get(userId)
    const adoption = life?.adoption ?? summarizeAdoption(null)
    const trialKey = getTrialWindowKey(subscription ?? null, now)
    let trialTotalPredict = 0
    let trialTotalTransform = 0
    if (trialKey) {
      for (const row of trialByUser.get(userId) ?? []) {
        if (row.dateKey >= trialKey) {
          trialTotalPredict += row.trialPredictCount
          trialTotalTransform += row.trialTransformCount
        }
      }
    }
    // Keep quota computation strictly on plan columns so bonus calls never reduce plan allowance.
    const quota = computeAiQuota(subscription ?? null, {
      todayPredict: d?.planPredict ?? 0,
      todayTransform: d?.planTransform ?? 0,
      trialTodayPredict: d?.trialPredict ?? 0,
      trialTodayTransform: d?.trialTransform ?? 0,
      monthPredict: m?.planPredict ?? 0,
      monthTransform: m?.planTransform ?? 0,
      trialMonthPredict: m?.trialPredict ?? 0,
      trialMonthTransform: m?.trialTransform ?? 0,
      trialTotalPredict,
      trialTotalTransform,
    }, now).view
    return {
      todayPredict: d?.predict ?? 0, todayTransform: d?.transform ?? 0,
      monthPredict: m?.predict ?? 0, monthTransform: m?.transform ?? 0,
      totalPredict: lifetimeCalls(life?.planPredict, life?.bonusPredict, subscription?.bonusPredictUsed),
      totalTransform: lifetimeCalls(life?.planTransform, life?.bonusTransform, subscription?.bonusTransformUsed),
      totalTokens: life?.tokens ?? 0,
      wordCommits: adoption.wordCommits,
      spaceWordCommits: adoption.spaceWordCommits,
      tabWordCommits: adoption.tabWordCommits,
      aiShownCount: adoption.aiShownCount,
      aiAcceptedCount: adoption.aiAcceptedCount,
      adoptionRate: adoption.adoptionRate,
      quota,
    }
  }
}

export async function listAdminUsers(now = new Date()) {
  const [users, usageFor] = await Promise.all([
    prisma.user.findMany({
      select: {
        id: true,
        name: true,
        nickname: true,
        qqId: true,
        telegramId: true,
        email: true,
        status: true,
        createAt: true,
        roles: { select: { id: true, name: true, value: true } },
        aiSubscription: { include: subscriptionInclude },
        _count: { select: { batches: true, pullRequests: true } },
      },
      orderBy: { createAt: 'desc' },
    }),
    adminUsageByUser(now),
  ])

  return users.map(({ aiSubscription, ...user }) => {
    const { quota, ...aiUsage } = usageFor(user.id, aiSubscription)
    return {
      ...user,
      subscription: subscriptionSummary(aiSubscription, user, now),
      aiUsage,
      aiQuota: quota,
    }
  })
}

function recentUsage(now: Date) {
  return { gte: aiCalendar(new Date(now.getTime() - 29 * DAY)).dateKey, lte: aiCalendar(now).dateKey }
}

export async function adminUserUsage(userId: number, now = new Date()) {
  const period = aiCalendar(now)
  const [user, daily, orders, lifetime] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, roles: { select: { value: true } }, aiSubscription: { include: subscriptionInclude } },
    }),
    prisma.aiUsageDaily.findMany({ where: { userId, dateKey: recentUsage(now) }, orderBy: { dateKey: 'desc' } }),
    prisma.paymentOrder.findMany({ where: { userId }, select: orderSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
    prisma.aiUsageDaily.aggregate({ where: { userId }, _sum: { ...allCounts, ...tokenCounts, ...ADOPTION_SUM_FIELDS } }),
  ])
  if (!user) throw new BillingError('用户不存在', 404)
  const trialKey = getTrialWindowKey(user.aiSubscription, now)
  const rollup = await fetchUserUsageRollup(prisma, userId, period.dateKey, period.monthKey, trialKey)
  const quota = computeAiQuota(user.aiSubscription, rollup, now).view
  const lifeTotals = usageTotals(lifetime._sum)
  const adoption = summarizeAdoption(lifetime._sum)
  return {
    subscription: subscriptionSummary(user.aiSubscription, user, now),
    quota,
    usage: {
      totalPredict: lifetimeCalls(lifetime._sum.predictCount, lifetime._sum.bonusPredictCount, user.aiSubscription?.bonusPredictUsed),
      totalTransform: lifetimeCalls(lifetime._sum.transformCount, lifetime._sum.bonusTransformCount, user.aiSubscription?.bonusTransformUsed),
      totalTokens: lifeTotals.tokens,
      wordCommits: adoption.wordCommits,
      spaceWordCommits: adoption.spaceWordCommits,
      tabWordCommits: adoption.tabWordCommits,
      aiShownCount: adoption.aiShownCount,
      aiAcceptedCount: adoption.aiAcceptedCount,
      adoptionRate: adoption.adoptionRate,
    },
    daily,
    orders,
  }
}

export async function adminOverview(now = new Date()) {
  const { dateKey, monthKey } = aiCalendar(now)
  const monthStart = new Date(`${monthKey}-01T00:00:00+08:00`)
  const sums = { ...allCounts, ...tokenCounts }
  const activeWhere = { startsAt: { lte: now }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }
  const [subscribers, activeTrials, today, last30Days, revenue, monthRevenue, recentOrders, usage, aiQuality] = await Promise.all([
    prisma.userSubscription.groupBy({
      by: ['tier'], where: { ...activeWhere, status: 'ACTIVE', tier: { in: ['lite', 'pro', 'max'] } }, _count: true,
    }),
    prisma.userSubscription.count({ where: { ...activeWhere, status: 'TRIAL', tier: 'trial' } }),
    prisma.aiUsageDaily.aggregate({ where: { dateKey }, _sum: sums }),
    prisma.aiUsageDaily.aggregate({ where: { dateKey: recentUsage(now) }, _sum: sums }),
    prisma.paymentOrder.aggregate({ where: { status: 'PAID' }, _sum: { amountFen: true } }),
    prisma.paymentOrder.aggregate({ where: { status: 'PAID', paidAt: { gte: monthStart, lte: now } }, _sum: { amountFen: true } }),
    prisma.paymentOrder.findMany({ select: orderSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 10 }),
    prisma.aiUsageDaily.groupBy({ by: ['userId'], where: { dateKey: recentUsage(now) }, _sum: sums }),
    getGlobalAdoptionOverview(now),
  ])
  const activeByTier = { lite: 0, pro: 0, max: 0 }
  for (const { tier, _count } of subscribers) {
    if (tier === 'lite' || tier === 'pro' || tier === 'max') activeByTier[tier] = _count
  }
  const top = usage.map(row => ({ userId: row.userId, ...usageTotals(row._sum) }))
    .sort((a, b) => (b.predict + b.transform) - (a.predict + a.transform) || a.userId - b.userId).slice(0, 10)
  const names = await prisma.user.findMany({ where: { id: { in: top.map(row => row.userId) } }, ...identity })
  const users = new Map(names.map(user => [user.id, user]))
  return {
    activeByTier, activeSubscribers: activeByTier.lite + activeByTier.pro + activeByTier.max, activeTrials,
    today: usageTotals(today._sum), last30Days: usageTotals(last30Days._sum),
    paidRevenueFen: revenue._sum.amountFen ?? 0, monthRevenueFen: monthRevenue._sum.amountFen ?? 0,
    recentOrders, topUsers: top.map(row => ({ ...row, user: users.get(row.userId) ?? null })),
    aiQuality,
  }
}

async function getPlan(slug: unknown, paidOnly = false) {
  if (typeof slug !== 'string' || !plans.includes(slug) || (paidOnly && ['free', 'trial'].includes(slug))) {
    throw new BillingError('无效的订阅计划')
  }
  if (slug === 'free') return null
  await ensureDefaultSubscriptionPlans()
  const plan = await prisma.subscriptionPlan.findUnique({ where: { slug } })
  if (!plan?.enabled) throw new BillingError('订阅计划不可用', 409)
  return plan
}

export async function updateAdminSubscription(userId: number, body: Record<string, unknown>, adminId?: number) {
  const plan = body.planSlug === undefined ? undefined : await getPlan(body.planSlug)
  const revoke = body.revoke === true
  const duration = body.durationDays === undefined ? undefined : integer(body.durationDays, 1, 36_500)
  const extend = body.extendDays === undefined ? undefined : integer(body.extendDays, 1, 36_500)
  const expiry = body.expiresAt === undefined ? undefined
    : new Date(typeof body.expiresAt === 'string' && /^\d{4}-\d\d-\d\dT/.test(body.expiresAt) ? body.expiresAt : NaN)
  const balance = (key: 'Predict' | 'Transform') => {
    const set = body[`bonus${key}Balance`]
    const add = body[`addBonus${key}`]
    if (set !== undefined && add !== undefined) throw new BillingError('额度不能同时设置和追加')
    return set !== undefined ? integer(set) : add !== undefined ? { increment: integer(add) } : undefined
  }
  const predict = balance('Predict')
  const transform = balance('Transform')
  if (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 300)) {
    throw new BillingError('备注不得超过 300 字')
  }
  const note = typeof body.note === 'string' ? body.note.trim() || null : null
  if ((body.revoke !== undefined && body.revoke !== true) ||
      (duration !== undefined && expiry !== undefined) ||
      (extend !== undefined && (plan !== undefined || duration !== undefined || expiry !== undefined)) ||
      (plan === null && (duration !== undefined || expiry !== undefined)) ||
      (revoke && [plan, duration, extend, expiry, predict, transform].some(value => value !== undefined)) ||
      (!revoke && [plan, duration, extend, expiry, predict, transform].every(value => value === undefined))) {
    throw new BillingError('订阅操作参数冲突或为空')
  }
  return prisma.$transaction(async tx => {
    await lockAiAccount(tx, userId)
    const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, roles: { select: { value: true } } } })
    if (!user) throw new BillingError('用户不存在', 404)
    const existing = await tx.userSubscription.findUnique({ where: { userId } })
    const now = new Date()
    if (expiry && !(expiry > now)) throw new BillingError('到期时间必须晚于当前时间')
    const changeExpiry = duration !== undefined || extend !== undefined || expiry !== undefined
    const tier: SubscriptionTier = revoke || plan === null ? 'free' : plan?.tier ?? existing?.tier ?? 'free'
    if (changeExpiry && tier === 'free') throw new BillingError('免费计划没有到期时间', 409)
    if (extend && isActiveSubscription(existing, now) && !existing?.expiresAt) throw new BillingError('当前订阅没有到期时间', 409)
    const assign = plan !== undefined || revoke
    const restart = assign || (changeExpiry && !isActiveSubscription(existing, now))
    const expiryBase = extend ? Math.max(now.getTime(), existing?.expiresAt?.getTime() ?? 0) : now.getTime()
    const days = extend ?? duration ?? plan?.durationDays
    const startsAt = restart ? now : existing?.startsAt ?? now
    const expiresAt = revoke ? null : expiry ?? (days ? new Date(expiryBase + days * DAY) : assign ? null : existing?.expiresAt ?? null)
    const status = revoke ? 'REVOKED' : restart ? (tier === 'trial' ? 'TRIAL' : tier === 'free' ? 'EXPIRED' : 'ACTIVE') : existing?.status ?? 'EXPIRED'
    const nextBalance = (input: typeof predict, current = 0) =>
      integer(typeof input === 'number' ? input : current + (input?.increment ?? 0))
    const nextUsed = (input: typeof predict, currentBalance = 0, currentUsed = 0) => {
      if (revoke) return 0
      if (typeof input === 'number') return 0
      if (input?.increment && input.increment > 0 && currentBalance === 0) return 0
      return currentUsed
    }
    const data = {
      tier, status, startsAt, expiresAt,
      planId: assign ? plan?.id ?? null : existing?.planId,
      source: assign ? 'ADMIN_GRANT' as const : existing?.source ?? 'ADMIN_GRANT' as const,
      externalSubId: assign ? null : existing?.externalSubId,
      trialClaimedAt: existing?.trialClaimedAt ?? (tier === 'trial' ? now : null),
      bonusPredictBalance: revoke ? 0 : nextBalance(predict, existing?.bonusPredictBalance),
      bonusTransformBalance: revoke ? 0 : nextBalance(transform, existing?.bonusTransformBalance),
      bonusPredictUsed: nextUsed(predict, existing?.bonusPredictBalance, existing?.bonusPredictUsed),
      bonusTransformUsed: nextUsed(transform, existing?.bonusTransformBalance, existing?.bonusTransformUsed),
    } satisfies Prisma.UserSubscriptionUncheckedUpdateInput
    const subscription = await tx.userSubscription.upsert({
      where: { userId }, create: { userId, ...data }, update: data, include: subscriptionInclude,
    })
    if (plan?.slug === 'trial') {
      // Clear only today's trial counters so an admin-regranted trial starts with fresh quota
      // without touching total daily usage or global daily budget accounting.
      await tx.aiUsageDaily.updateMany({
        where: { userId, dateKey: aiCalendar(now).dateKey },
        data: { trialPredictCount: 0, trialTransformCount: 0 },
      })
    }
    const actionParts: string[] = []
    if (revoke) {
      actionParts.push('撤销订阅与额度')
    } else {
      if (plan !== undefined) {
        const planLabel = plan ? `${plan.name}${days ? `（${days} 天）` : ''}` : '免费版'
        actionParts.push(`授予 ${planLabel}`)
      } else if (extend !== undefined) {
        actionParts.push(`延长 ${extend} 天`)
      } else if (duration !== undefined) {
        actionParts.push(`设置有效期 ${duration} 天`)
      } else if (expiry !== undefined) {
        actionParts.push(`设置到期至 ${expiry.toISOString().slice(0, 10)}`)
      }
      if (typeof predict === 'number') actionParts.push(`设置联想额度 ${predict}`)
      else if (predict?.increment) actionParts.push(`+${predict.increment} 联想`)
      if (typeof transform === 'number') actionParts.push(`设置润色额度 ${transform}`)
      else if (transform?.increment) actionParts.push(`+${transform.increment} 润色`)
    }
    const actor = adminId ? `管理员 #${adminId}` : '管理员'
    const auditNote = `${actor}：${actionParts.join('，')}${note ? `｜备注：${note}` : ''}`
    await tx.paymentOrder.create({
      data: {
        orderNo: 'AG' + randomBytes(12).toString('hex').toUpperCase(),
        userId,
        purpose: 'ADMIN_GRANT',
        planId: revoke ? null : (plan?.id ?? existing?.planId ?? null),
        channel: 'ADMIN_GRANT',
        amountFen: 0,
        status: revoke ? 'CANCELED' : 'PAID',
        paidAt: revoke ? null : now,
        payerNote: auditNote.slice(0, 500),
        rawMetadata: {
          adminId: adminId ?? null,
          action: revoke ? 'revoke' : 'update',
          planSlug: plan === null ? 'free' : (plan?.slug ?? null),
          durationDays: duration ?? null,
          extendDays: extend ?? null,
          bonusPredict: typeof predict === 'number' ? predict : (predict?.increment ?? null),
          bonusTransform: typeof transform === 'number' ? transform : (transform?.increment ?? null),
          note,
        },
      },
    })
    const summary = subscriptionSummary(subscription, user, now)
    billingAuditLog(revoke ? 'subscription.revoke' : 'subscription.update', {
      adminId: adminId ?? null,
      userId,
      tier: summary.tier,
      planSlug: summary.planSlug,
      status: summary.status,
      expiresAt: summary.expiresAt?.toISOString() ?? null,
      bonusPredictBalance: summary.bonusPredictBalance,
      bonusTransformBalance: summary.bonusTransformBalance,
    })
    return { subscription: summary }
  })
}

const codeSelect = {
  id: true, codePreview: true, plan: planName, durationDays: true, bonusPredict: true, bonusTransform: true,
  usedAt: true, usedBy: identity, expiresAt: true, revokedAt: true, note: true, createdAt: true,
} as const

export async function listCodes() {
  const now = new Date()
  const codes = await prisma.redemptionCode.findMany({
    select: codeSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200,
  })
  return codes.map(code => ({ ...code, isExpired: code.expiresAt !== null && code.expiresAt <= now }))
}

export async function generateCodes(adminId: number, body: Record<string, unknown>) {
  const count = integer(body.count, 1, 50)
  const plan = body.planSlug == null ? null : await getPlan(body.planSlug, true)
  const durationDays = body.durationDays === undefined ? plan?.durationDays ?? 0 : integer(body.durationDays, plan ? 1 : 0, plan ? 36_500 : 0)
  const bonusPredict = integer(body.bonusPredict ?? 0)
  const bonusTransform = integer(body.bonusTransform ?? 0)
  if (!plan && !bonusPredict && !bonusTransform) throw new BillingError('请选择计划或填写附加额度')
  if (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 500)) throw new BillingError('备注不得超过 500 字')
  const note = typeof body.note === 'string' ? body.note.trim() || null : null
  const codes = Array.from({ length: count }, () => randomBytes(16).toString('hex').toUpperCase())
  await prisma.redemptionCode.createMany({
    data: codes.map(code => ({
      codeHash: redemptionCodeHash(code), codePreview: `${code.slice(0, 4)}…${code.slice(-4)}`,
      durationDays, bonusPredict, bonusTransform, planId: plan?.id, note, createdByUserId: adminId,
    })),
  })
  billingAuditLog('codes.generate', {
    adminId,
    count,
    planSlug: plan?.slug ?? null,
    durationDays,
    bonusPredict,
    bonusTransform,
  })
  return { codes }
}
