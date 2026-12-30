export const DAY_MS = 86_400_000
export const SHANGHAI_OFFSET_MS = 8 * 3_600_000

export interface AiCalendarPeriod {
  dateKey: string
  monthKey: string
  resetAt: Date
  monthResetAt: Date
}

export function aiCalendar(now: Date): AiCalendarPeriod {
  const local = new Date(now.getTime() + SHANGHAI_OFFSET_MS)
  return {
    dateKey: local.toISOString().slice(0, 10),
    monthKey: local.toISOString().slice(0, 7),
    resetAt: new Date(Math.floor(local.getTime() / DAY_MS) * DAY_MS + DAY_MS - SHANGHAI_OFFSET_MS),
    monthResetAt: new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1) - SHANGHAI_OFFSET_MS),
  }
}

export function isActiveSubscription(
  subscription: { status: string; startsAt: Date; expiresAt: Date | null } | null,
  now: Date,
): boolean {
  return Boolean(
    subscription
    && ['TRIAL', 'ACTIVE'].includes(subscription.status)
    && subscription.startsAt <= now
    && (!subscription.expiresAt || subscription.expiresAt > now),
  )
}

export interface AiQuotaPlanLimits {
  dailyPredictLimit: number
  monthlyPredictLimit: number
  dailyTransformLimit: number
  monthlyTransformLimit: number
}

export interface AiQuotaSubscriptionInput {
  tier: string
  status: string
  startsAt: Date
  expiresAt: Date | null
  trialClaimedAt?: Date | null
  bonusPredictBalance?: number | null
  bonusTransformBalance?: number | null
  bonusPredictUsed?: number | null
  bonusTransformUsed?: number | null
  plan?: AiQuotaPlanLimits | null
}

export interface AiQuotaUsageCounts {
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
}

export interface QuotaMeter {
  left: number
  total: number
}

export interface QuotaPair {
  predict: QuotaMeter
  transform: QuotaMeter
}

export interface AiQuotaRemainingView {
  today: QuotaPair
  period: QuotaPair & { isTrial: boolean }
  pack: QuotaPair
}

export interface ComputedAiQuota {
  active: boolean
  isTrial: boolean
  limits: {
    dailyPredict: number
    monthlyPredict: number
    dailyTransform: number
    monthlyTransform: number
  }
  quotaToday: { predict: number; transform: number }
  quotaTotal: { predict: number; transform: number }
  remaining: {
    dailyPredict: number
    dailyTransform: number
    monthlyPredict: number
    monthlyTransform: number
  }
  bonus: {
    predict: number
    transform: number
    predictUsed: number
    transformUsed: number
    predictTotal: number
    transformTotal: number
  }
  view: AiQuotaRemainingView
}

export function getTrialWindowKey(
  subscription: Pick<AiQuotaSubscriptionInput, 'tier' | 'status' | 'startsAt' | 'expiresAt' | 'trialClaimedAt'> | null,
  now: Date,
): string | null {
  const current = isActiveSubscription(subscription, now) ? subscription : null
  const trialWindowStart = current?.tier === 'trial'
    ? current.startsAt
    : subscription?.trialClaimedAt ?? null
  return trialWindowStart ? aiCalendar(trialWindowStart).dateKey : null
}

/**
 * Single authoritative AI quota calculation used by both runtime enforcement
 * (`snapshotWithGlobal`) and admin usage listings (`adminUsageByUser`).
 */
export function computeAiQuota(
  subscription: AiQuotaSubscriptionInput | null,
  usage: AiQuotaUsageCounts,
  now: Date,
): ComputedAiQuota {
  const active = isActiveSubscription(subscription, now)
  const current = active ? subscription : null
  const plan = current?.plan ?? null
  const isTrial = current?.tier === 'trial'

  const quotaToday = isTrial
    ? { predict: usage.trialTodayPredict, transform: usage.trialTodayTransform }
    : {
        predict: Math.max(0, usage.todayPredict - usage.trialTodayPredict),
        transform: Math.max(0, usage.todayTransform - usage.trialTodayTransform),
      }

  const quotaTotal = isTrial
    ? { predict: usage.trialTotalPredict, transform: usage.trialTotalTransform }
    : {
        predict: Math.max(0, usage.monthPredict - usage.trialMonthPredict),
        transform: Math.max(0, usage.monthTransform - usage.trialMonthTransform),
      }

  const limits = {
    dailyPredict: plan?.dailyPredictLimit ?? 0,
    monthlyPredict: plan?.monthlyPredictLimit ?? 0,
    dailyTransform: plan?.dailyTransformLimit ?? 0,
    monthlyTransform: plan?.monthlyTransformLimit ?? 0,
  }

  const remaining = {
    dailyPredict: Math.max(0, limits.dailyPredict - quotaToday.predict),
    dailyTransform: Math.max(0, limits.dailyTransform - quotaToday.transform),
    monthlyPredict: Math.max(0, limits.monthlyPredict - quotaTotal.predict),
    monthlyTransform: Math.max(0, limits.monthlyTransform - quotaTotal.transform),
  }

  const bonusPredict = Math.max(0, subscription?.bonusPredictBalance ?? 0)
  const bonusTransform = Math.max(0, subscription?.bonusTransformBalance ?? 0)
  const bonusPredictUsed = Math.max(0, subscription?.bonusPredictUsed ?? 0)
  const bonusTransformUsed = Math.max(0, subscription?.bonusTransformUsed ?? 0)
  const bonusPredictTotal = bonusPredict + bonusPredictUsed
  const bonusTransformTotal = bonusTransform + bonusTransformUsed

  return {
    active,
    isTrial,
    limits,
    quotaToday,
    quotaTotal,
    remaining,
    bonus: {
      predict: bonusPredict,
      transform: bonusTransform,
      predictUsed: bonusPredictUsed,
      transformUsed: bonusTransformUsed,
      predictTotal: bonusPredictTotal,
      transformTotal: bonusTransformTotal,
    },
    view: {
      today: {
        predict: {
          left: Math.min(remaining.dailyPredict, remaining.monthlyPredict),
          total: limits.dailyPredict,
        },
        transform: {
          left: Math.min(remaining.dailyTransform, remaining.monthlyTransform),
          total: limits.dailyTransform,
        },
      },
      period: {
        predict: { left: remaining.monthlyPredict, total: limits.monthlyPredict },
        transform: { left: remaining.monthlyTransform, total: limits.monthlyTransform },
        isTrial,
      },
      pack: {
        predict: { left: bonusPredict, total: bonusPredictTotal },
        transform: { left: bonusTransform, total: bonusTransformTotal },
      },
    },
  }
}

export function formatExpiryInWords(
  expiresAt: Date | string | null,
  status: string,
  now = new Date(),
): string {
  if (!expiresAt || status === 'NONE' || status === 'REVOKED') return ''
  const exp = typeof expiresAt === 'string' ? new Date(expiresAt) : expiresAt
  if (Number.isNaN(exp.getTime())) return ''

  const expLocal = new Date(exp.getTime() + SHANGHAI_OFFSET_MS)
  const nowLocal = new Date(now.getTime() + SHANGHAI_OFFSET_MS)

  if (status === 'EXPIRED') {
    const y = expLocal.getUTCFullYear()
    const m = expLocal.getUTCMonth() + 1
    const d = expLocal.getUTCDate()
    return `${y}/${m}/${d}`
  }

  const todayKey = aiCalendar(now).dateKey
  const tomorrowKey = aiCalendar(new Date(now.getTime() + DAY_MS)).dateKey
  const expKey = expLocal.toISOString().slice(0, 10)
  const hhmm = expLocal.toISOString().slice(11, 16)

  if (expKey === todayKey) return `今天 ${hhmm} 到期`
  if (expKey === tomorrowKey) return `明天 ${hhmm} 到期`

  const y = expLocal.getUTCFullYear()
  const m = expLocal.getUTCMonth() + 1
  const d = expLocal.getUTCDate()
  if (y === nowLocal.getUTCFullYear()) return `${m} 月 ${d} 日到期`
  return `${y}/${m}/${d} 到期`
}
