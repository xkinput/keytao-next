import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import {
  activateSubscriptionForUser,
  checkAndConsumeAiQuota,
  ensureDefaultSubscriptionPlans,
  getUserAiEntitlement,
  refundAiQuota,
} from '../aiEntitlement'
import {
  adminOverview,
  adminUsageByUser,
  adminUserUsage,
} from '../adminBilling'
import { classifyAdoptionQuality, getGlobalAdoptionOverview } from '../aiAdoptionMetrics'
import { WORD_COMMITS_START_DATE } from '../usageStats'
import { GET as getAdminStats } from '@/app/api/admin/stats/route'

const { getSession } = vi.hoisted(() => ({ getSession: vi.fn() }))
vi.mock('@/lib/auth', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/auth')>(),
  getSession,
}))

const DAY_MS = 86_400_000
const NOW = new Date('2027-01-02T14:00:00+08:00')
const TODAY_KEY = '2027-01-02'

async function cleanup() {
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "AiUsageDaily",
      "PaymentOrder",
      "UserSubscription",
      batches,
      sync_tasks
    CASCADE
  `)
  await prisma.$executeRaw`DELETE FROM users WHERE email LIKE 'stats_acc_%@example.com'`
}

beforeAll(async () => {
  await ensureDefaultSubscriptionPlans()
})

beforeEach(async () => {
  vi.useRealTimers()
  getSession.mockReset()
  await cleanup()
})

afterEach(async () => {
  vi.useRealTimers()
  await cleanup()
})

describe('admin stats accuracy on PostgreSQL', () => {
  it('counts bonus predict and transform in daily bonus columns, refunds safely without negative values, and leaves plan quota untouched', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)

    const user = await prisma.user.create({
      data: { name: 'stats_acc_bonus', email: 'stats_acc_bonus@example.com' },
    })
    const lite = await prisma.subscriptionPlan.findUniqueOrThrow({ where: { slug: 'lite_monthly' } })
    await activateSubscriptionForUser({
      userId: user.id,
      planId: lite.id,
      source: 'ADMIN_GRANT',
      bonusPredict: 5,
      bonusTransform: 3,
    })

    // Exhaust today's Lite daily quota so the next predict & transform draw from bonus.
    await prisma.aiUsageDaily.create({
      data: {
        userId: user.id,
        dateKey: TODAY_KEY,
        predictCount: lite.dailyPredictLimit,
        transformCount: lite.dailyTransformLimit,
      },
    })

    const quotaBefore = await getUserAiEntitlement(user.id)
    expect(quotaBefore.usage.remaining.dailyPredict).toBe(0)
    expect(quotaBefore.usage.remaining.dailyTransform).toBe(0)
    expect(quotaBefore.usage.remaining.monthlyPredict).toBe(lite.monthlyPredictLimit - lite.dailyPredictLimit)
    expect(quotaBefore.usage.remaining.monthlyTransform).toBe(lite.monthlyTransformLimit - lite.dailyTransformLimit)

    const bonusPredict = await checkAndConsumeAiQuota(user.id, 'predict')
    const bonusTransform = await checkAndConsumeAiQuota(user.id, 'transform')
    expect(bonusPredict).toEqual({ allowed: true, dateKey: TODAY_KEY, source: 'bonus' })
    expect(bonusTransform).toEqual({ allowed: true, dateKey: TODAY_KEY, source: 'bonus' })

    const rowAfterConsume = await prisma.aiUsageDaily.findUniqueOrThrow({
      where: { userId_dateKey: { userId: user.id, dateKey: TODAY_KEY } },
    })
    expect(rowAfterConsume.predictCount).toBe(lite.dailyPredictLimit)
    expect(rowAfterConsume.transformCount).toBe(lite.dailyTransformLimit)
    expect(rowAfterConsume.bonusPredictCount).toBe(1)
    expect(rowAfterConsume.bonusTransformCount).toBe(1)

    // Plan remaining quota stays identical after bonus calls (both runtime entitlement and admin views).
    const quotaAfterBonus = await getUserAiEntitlement(user.id)
    expect(quotaAfterBonus.usage.remaining).toEqual(quotaBefore.usage.remaining)
    expect(quotaAfterBonus.usage.bonus).toMatchObject({ predict: 4, predictUsed: 1, transform: 2, transformUsed: 1 })

    const sub = await prisma.userSubscription.findUniqueOrThrow({
      where: { userId: user.id },
      include: { plan: true },
    })
    const adminUsageFor = await adminUsageByUser(NOW)
    const adminEntry = adminUsageFor(user.id, sub)
    expect(adminEntry.quota.period.predict.left).toBe(lite.monthlyPredictLimit - lite.dailyPredictLimit)
    expect(adminEntry.quota.period.transform.left).toBe(lite.monthlyTransformLimit - lite.dailyTransformLimit)
    expect(adminEntry.todayPredict).toBe(lite.dailyPredictLimit + 1)
    expect(adminEntry.todayTransform).toBe(lite.dailyTransformLimit + 1)

    // Refund decrements bonus daily counts back to 0, and a second refund clamps at 0.
    await refundAiQuota(user.id, 'predict', TODAY_KEY, 'bonus')
    await refundAiQuota(user.id, 'predict', TODAY_KEY, 'bonus')
    await refundAiQuota(user.id, 'transform', TODAY_KEY, 'bonus')
    await refundAiQuota(user.id, 'transform', TODAY_KEY, 'bonus')

    const rowAfterRefund = await prisma.aiUsageDaily.findUniqueOrThrow({
      where: { userId_dateKey: { userId: user.id, dateKey: TODAY_KEY } },
    })
    expect(rowAfterRefund.predictCount).toBe(lite.dailyPredictLimit)
    expect(rowAfterRefund.transformCount).toBe(lite.dailyTransformLimit)
    expect(rowAfterRefund.bonusPredictCount).toBe(0)
    expect(rowAfterRefund.bonusTransformCount).toBe(0)

    // Refund also succeeds cleanly when the daily row for that dateKey does not exist.
    await refundAiQuota(user.id, 'predict', '2026-12-20', 'bonus')
    expect(await prisma.aiUsageDaily.findUnique({
      where: { userId_dateKey: { userId: user.id, dateKey: '2026-12-20' } },
    })).toBeNull()
  })

  it('includes bonus calls in adminOverview, adminUsageByUser, and adminUserUsage with lifetime max rule in both directions', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)

    const [legacyUser, resetPackUser] = await Promise.all([
      prisma.user.create({ data: { name: 'stats_acc_legacy', email: 'stats_acc_legacy@example.com' } }),
      prisma.user.create({ data: { name: 'stats_acc_reset', email: 'stats_acc_reset@example.com' } }),
    ])
    const lite = await prisma.subscriptionPlan.findUniqueOrThrow({ where: { slug: 'lite_monthly' } })

    // Direction 1 (legacyUser): bonusUsed (50 / 12) > sum(daily bonus) (10 / 4), e.g. pre-migration calls.
    await activateSubscriptionForUser({
      userId: legacyUser.id,
      planId: lite.id,
      source: 'ADMIN_GRANT',
      bonusPredict: 100,
      bonusTransform: 20,
    })
    await prisma.userSubscription.update({
      where: { userId: legacyUser.id },
      data: { bonusPredictUsed: 50, bonusTransformUsed: 12 },
    })
    await prisma.aiUsageDaily.createMany({
      data: [
        { userId: legacyUser.id, dateKey: TODAY_KEY, predictCount: 1, transformCount: 0, bonusPredictCount: 10, bonusTransformCount: 4 },
      ],
    })

    // Direction 2 (resetPackUser): sum(daily bonus) (30 / 8) > bonusUsed (2 / 1) after a new pack reset bonusUsed.
    await activateSubscriptionForUser({
      userId: resetPackUser.id,
      source: 'ADMIN_GRANT',
      bonusPredict: 100,
      bonusTransform: 20,
    })
    await prisma.userSubscription.update({
      where: { userId: resetPackUser.id },
      data: { bonusPredictUsed: 2, bonusTransformUsed: 1 },
    })
    await prisma.aiUsageDaily.createMany({
      data: [
        { userId: resetPackUser.id, dateKey: '2026-12-28', predictCount: 5, transformCount: 2, bonusPredictCount: 20, bonusTransformCount: 5 },
        { userId: resetPackUser.id, dateKey: TODAY_KEY, predictCount: 0, transformCount: 0, bonusPredictCount: 10, bonusTransformCount: 3 },
      ],
    })

    const overview = await adminOverview(NOW)
    expect(overview.today).toMatchObject({ predict: 21, transform: 7 })
    expect(overview.last30Days).toMatchObject({ predict: 46, transform: 14 })
    expect(overview.topUsers.map(u => ({ userId: u.userId, predict: u.predict, transform: u.transform }))).toEqual([
      { userId: resetPackUser.id, predict: 35, transform: 10 },
      { userId: legacyUser.id, predict: 11, transform: 4 },
    ])

    const [legacySub, resetSub] = await Promise.all([
      prisma.userSubscription.findUniqueOrThrow({ where: { userId: legacyUser.id }, include: { plan: true } }),
      prisma.userSubscription.findUniqueOrThrow({ where: { userId: resetPackUser.id }, include: { plan: true } }),
    ])
    const usageFor = await adminUsageByUser(NOW)

    // legacyUser: plan=1/0, dailyBonus=10/4, bonusUsed=50/12 => lifetime=51/12; plan quota still only sees plan=1/0
    const legacyRow = usageFor(legacyUser.id, legacySub)
    expect(legacyRow).toMatchObject({
      todayPredict: 11,
      todayTransform: 4,
      monthPredict: 11,
      monthTransform: 4,
      totalPredict: 51,
      totalTransform: 12,
    })
    expect(legacyRow.quota.today.predict.left).toBe(lite.dailyPredictLimit - 1)
    expect(legacyRow.quota.period.predict.left).toBe(lite.monthlyPredictLimit - 1)

    // resetPackUser: plan=5/2, dailyBonus=30/8, bonusUsed=2/1 => lifetime=35/10
    const resetRow = usageFor(resetPackUser.id, resetSub)
    expect(resetRow).toMatchObject({
      todayPredict: 10,
      todayTransform: 3,
      monthPredict: 10,
      monthTransform: 3,
      totalPredict: 35,
      totalTransform: 10,
    })

    const [legacyDetail, resetDetail] = await Promise.all([
      adminUserUsage(legacyUser.id, NOW),
      adminUserUsage(resetPackUser.id, NOW),
    ])
    expect(legacyDetail.usage).toMatchObject({ totalPredict: 51, totalTransform: 12 })
    expect(legacyDetail.quota.period.predict.left).toBe(lite.monthlyPredictLimit - 1)
    expect(legacyDetail.daily[0]).toMatchObject({ predictCount: 1, bonusPredictCount: 10, transformCount: 0, bonusTransformCount: 4 })

    expect(resetDetail.usage).toMatchObject({ totalPredict: 35, totalTransform: 10 })
    expect(resetDetail.daily).toHaveLength(2)
    expect(resetDetail.daily[0]).toMatchObject({ dateKey: TODAY_KEY, predictCount: 0, bonusPredictCount: 10, bonusTransformCount: 3 })
  })

  it('counts recent approved batches by reviewedAt and recent created non-Draft batches by createAt, ignoring old approved batches synced today', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)

    const admin = await prisma.user.create({
      data: {
        name: 'stats_acc_admin',
        email: 'stats_acc_admin@example.com',
        roles: {
          connectOrCreate: {
            where: { value: 'R:ROOT' },
            create: { name: 'Root', value: 'R:ROOT' },
          },
        },
      },
    })
    getSession.mockResolvedValue({ id: admin.id })

    const twentyDaysAgo = new Date(NOW.getTime() - 20 * DAY_MS)
    const twoDaysAgo = new Date(NOW.getTime() - 2 * DAY_MS)

    // 1. Approved 20 days ago, then synced today (updateAt moves to NOW) -> must NOT count in approvedBatches or submittedBatches.
    const oldApproved = await prisma.batch.create({
      data: {
        creatorId: admin.id,
        status: 'Approved',
        createAt: twentyDaysAgo,
        reviewedAt: twentyDaysAgo,
      },
    })
    const syncTask = await prisma.syncTask.create({ data: { status: 'Completed' } })
    await prisma.batch.update({
      where: { id: oldApproved.id },
      data: { syncTaskId: syncTask.id, updateAt: NOW },
    })

    // 2. Created 20 days ago, approved 2 days ago -> counts in approvedBatches, NOT in submittedBatches.
    await prisma.batch.create({
      data: {
        creatorId: admin.id,
        status: 'Approved',
        createAt: twentyDaysAgo,
        reviewedAt: twoDaysAgo,
      },
    })

    // 3. Created 2 days ago, status Submitted -> counts in submittedBatches only.
    await prisma.batch.create({
      data: {
        creatorId: admin.id,
        status: 'Submitted',
        createAt: twoDaysAgo,
      },
    })

    // 4. Created 2 days ago, status Draft -> must NOT count in submittedBatches.
    await prisma.batch.create({
      data: {
        creatorId: admin.id,
        status: 'Draft',
        createAt: twoDaysAgo,
      },
    })

    const res = await getAdminStats()
    expect(res).toBeDefined()
    if (!res) throw new Error('expected response')
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.recentStats).toEqual({
      submittedBatches: 1,
      approvedBatches: 1,
    })

    // Counting start note appears on 2027-01-02 and disappears once 30 days lie after WORD_COMMITS_START_DATE.
    expect(body.aiQuality.countingStartDate).toBe(WORD_COMMITS_START_DATE)
    expect(body.aiQuality.last30CountingSince).toBe(WORD_COMMITS_START_DATE)
    const after30Days = await getGlobalAdoptionOverview(new Date('2027-01-21T12:00:00+08:00'))
    expect(after30Days.countingStartDate).toBe(WORD_COMMITS_START_DATE)
    expect(after30Days.last30CountingSince).toBeNull()

    expect(classifyAdoptionQuality(19, 0.5)).toEqual({ qualityLevel: 'insufficient_data', qualityLabel: '数据还少' })
    expect(classifyAdoptionQuality(20, 0.3)).toEqual({ qualityLevel: 'excellent', qualityLabel: '采用率高' })
    expect(classifyAdoptionQuality(20, 0.15)).toEqual({ qualityLevel: 'good', qualityLabel: '采用率一般' })
    expect(classifyAdoptionQuality(20, 0.14)).toEqual({ qualityLevel: 'needs_tuning', qualityLabel: '采用率偏低' })
  })
})
