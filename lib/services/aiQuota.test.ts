import { describe, expect, it } from 'vitest'
import {
  computeAiQuota,
  formatExpiryInWords,
  getTrialWindowKey,
  type AiQuotaPlanLimits,
  type AiQuotaUsageCounts,
} from './aiQuota'

const TRIAL_PLAN: AiQuotaPlanLimits = {
  dailyPredictLimit: 150,
  monthlyPredictLimit: 300,
  dailyTransformLimit: 10,
  monthlyTransformLimit: 20,
}

const PRO_PLAN: AiQuotaPlanLimits = {
  dailyPredictLimit: 1200,
  monthlyPredictLimit: 25000,
  dailyTransformLimit: 130,
  monthlyTransformLimit: 2000,
}

const ZERO_USAGE: AiQuotaUsageCounts = {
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
}

// 2026-12-30 14:00:00 Asia/Shanghai
const NOW = new Date('2026-12-30T06:00:00.000Z')
const DAY = 86_400_000

describe('computeAiQuota', () => {
  it('clamps today remaining to 0 when trial total is used up even if today usage is 0', () => {
    const sub = {
      tier: 'trial',
      status: 'TRIAL',
      startsAt: new Date(NOW.getTime() - 2 * DAY),
      expiresAt: new Date(NOW.getTime() + 6 * 3_600_000),
      trialClaimedAt: new Date(NOW.getTime() - 2 * DAY),
      plan: TRIAL_PLAN,
    }
    const result = computeAiQuota(sub, {
      ...ZERO_USAGE,
      monthPredict: 300,
      trialMonthPredict: 300,
      trialTotalPredict: 300,
      monthTransform: 6,
      trialMonthTransform: 6,
      trialTotalTransform: 6,
    }, NOW)

    expect(result.active).toBe(true)
    expect(result.isTrial).toBe(true)
    // Raw daily remaining is 150 (so eligibility reports TRIAL_EXHAUSTED, not DAILY_QUOTA_EXCEEDED)
    expect(result.remaining.dailyPredict).toBe(150)
    expect(result.remaining.monthlyPredict).toBe(0)
    // Display view clamps today left to min(150, 0) = 0
    expect(result.view.today.predict).toEqual({ left: 0, total: 150 })
    expect(result.view.period.predict).toEqual({ left: 0, total: 300 })
    expect(result.view.today.transform).toEqual({ left: 10, total: 10 })
    expect(result.view.period.transform).toEqual({ left: 14, total: 20 })
    expect(result.view.period.isTrial).toBe(true)
    expect(result.view.pack).toEqual({
      predict: { left: 0, total: 0 },
      transform: { left: 0, total: 0 },
    })
  })

  it('excludes prior trial days and same-day trial calls after upgrading to a paid plan', () => {
    const sub = {
      tier: 'pro',
      status: 'ACTIVE',
      startsAt: NOW,
      expiresAt: new Date(NOW.getTime() + 30 * DAY),
      trialClaimedAt: new Date(NOW.getTime() - 2 * DAY),
      plan: PRO_PLAN,
    }
    const result = computeAiQuota(sub, {
      todayPredict: 200,
      trialTodayPredict: 150,
      todayTransform: 12,
      trialTodayTransform: 10,
      monthPredict: 350,
      trialMonthPredict: 300,
      monthTransform: 22,
      trialMonthTransform: 20,
      trialTotalPredict: 300,
      trialTotalTransform: 20,
    }, NOW)

    expect(result.isTrial).toBe(false)
    expect(result.quotaToday).toEqual({ predict: 50, transform: 2 })
    expect(result.quotaTotal).toEqual({ predict: 50, transform: 2 })
    expect(result.view.today.predict).toEqual({ left: 1150, total: 1200 })
    expect(result.view.today.transform).toEqual({ left: 128, total: 130 })
    expect(result.view.period.predict).toEqual({ left: 24950, total: 25000 })
    expect(result.view.period.transform).toEqual({ left: 1998, total: 2000 })
  })

  it('clamps active paid plan today remaining when monthly remaining is smaller than daily remaining', () => {
    const sub = {
      tier: 'pro',
      status: 'ACTIVE',
      startsAt: new Date(NOW.getTime() - 10 * DAY),
      expiresAt: new Date(NOW.getTime() + 20 * DAY),
      bonusPredictBalance: 500,
      bonusPredictUsed: 0,
      bonusTransformBalance: 80,
      bonusTransformUsed: 0,
      plan: PRO_PLAN,
    }
    const result = computeAiQuota(sub, {
      ...ZERO_USAGE,
      todayPredict: 100,
      monthPredict: 24950,
      todayTransform: 10,
      monthTransform: 1995,
    }, NOW)

    expect(result.view.today.predict).toEqual({ left: 50, total: 1200 })
    expect(result.view.period.predict).toEqual({ left: 50, total: 25000 })
    expect(result.view.today.transform).toEqual({ left: 5, total: 130 })
    expect(result.view.period.transform).toEqual({ left: 5, total: 2000 })
    expect(result.view.pack.predict).toEqual({ left: 500, total: 500 })
    expect(result.view.pack.transform).toEqual({ left: 80, total: 80 })
  })

  it('handles pack-only users with balance/(balance+used) without touching daily counts', () => {
    const sub = {
      tier: 'free',
      status: 'EXPIRED',
      startsAt: new Date(NOW.getTime() - 10 * DAY),
      expiresAt: null,
      bonusPredictBalance: 1940,
      bonusPredictUsed: 1060,
      bonusTransformBalance: 264,
      bonusTransformUsed: 36,
      plan: null,
    }
    const result = computeAiQuota(sub, ZERO_USAGE, NOW)

    expect(result.active).toBe(false)
    expect(result.view.today).toEqual({
      predict: { left: 0, total: 0 },
      transform: { left: 0, total: 0 },
    })
    expect(result.view.period).toEqual({
      predict: { left: 0, total: 0 },
      transform: { left: 0, total: 0 },
      isTrial: false,
    })
    expect(result.view.pack).toEqual({
      predict: { left: 1940, total: 3000 },
      transform: { left: 264, total: 300 },
    })
  })

  it('zeros plan limits when expired while keeping pack balances', () => {
    const sub = {
      tier: 'pro',
      status: 'ACTIVE',
      startsAt: new Date(NOW.getTime() - 35 * DAY),
      expiresAt: new Date(NOW.getTime() - 5 * DAY),
      bonusPredictBalance: 100,
      bonusPredictUsed: 50,
      plan: PRO_PLAN,
    }
    const result = computeAiQuota(sub, { ...ZERO_USAGE, todayPredict: 10, monthPredict: 100 }, NOW)

    expect(result.active).toBe(false)
    expect(result.view.today.predict).toEqual({ left: 0, total: 0 })
    expect(result.view.period.predict).toEqual({ left: 0, total: 0 })
    expect(result.view.pack.predict).toEqual({ left: 100, total: 150 })
  })

  it('zeros all plan and pack quotas when revoked', () => {
    const sub = {
      tier: 'free',
      status: 'REVOKED',
      startsAt: NOW,
      expiresAt: null,
      bonusPredictBalance: 0,
      bonusPredictUsed: 0,
      bonusTransformBalance: 0,
      bonusTransformUsed: 0,
      plan: null,
    }
    const result = computeAiQuota(sub, ZERO_USAGE, NOW)

    expect(result.active).toBe(false)
    expect(result.view.today.predict).toEqual({ left: 0, total: 0 })
    expect(result.view.period.predict).toEqual({ left: 0, total: 0 })
    expect(result.view.pack.predict).toEqual({ left: 0, total: 0 })
  })

  it('computes Shanghai trial window key from active trial startsAt', () => {
    // 2026-12-29T17:00:00Z is 2026-12-30 01:00 in Asia/Shanghai
    const start = new Date('2026-12-29T17:00:00.000Z')
    const key = getTrialWindowKey({
      tier: 'trial',
      status: 'TRIAL',
      startsAt: start,
      expiresAt: new Date(start.getTime() + 3 * DAY),
      trialClaimedAt: new Date('2026-12-01T00:00:00.000Z'),
    }, NOW)
    expect(key).toBe('2026-12-30')
  })
})

describe('formatExpiryInWords', () => {
  it('formats today, tomorrow, same-year, next-year, expired, and revoked', () => {
    // NOW is 2026-12-30 14:00 Shanghai
    expect(formatExpiryInWords('2026-12-30T12:43:00.000Z', 'TRIAL', NOW)).toBe('今天 20:43 到期')
    expect(formatExpiryInWords('2026-12-31T11:04:00.000Z', 'TRIAL', NOW)).toBe('明天 19:04 到期')
    expect(formatExpiryInWords('2026-12-24T04:00:00.000Z', 'ACTIVE', new Date('2026-12-01T04:00:00.000Z'))).toBe('12 月 24 日到期')
    expect(formatExpiryInWords('2027-01-24T04:00:00.000Z', 'ACTIVE', NOW)).toBe('2027/1/24 到期')
    expect(formatExpiryInWords('2026-12-20T04:00:00.000Z', 'EXPIRED', NOW)).toBe('2026/12/20')
    expect(formatExpiryInWords(null, 'REVOKED', NOW)).toBe('')
    expect(formatExpiryInWords(null, 'NONE', NOW)).toBe('')
  })
})
