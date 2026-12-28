import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { aiCalendar } from './aiEntitlement'
import {
  checkUnchargedReservation,
  globalDailyUnchargedLimit,
  globalUnchargedKey,
  releaseAiUnchargedCall,
  reserveAiUnchargedCall,
  UNCHARGED_LIMIT_EXCEEDED_CODE,
  UNCHARGED_LIMIT_EXCEEDED_ERROR,
  userDailyUnchargedLimit,
  userUnchargedKey,
} from './aiUnchargedLimit'

const { queryRaw, executeRaw } = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  executeRaw: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: { $queryRaw: queryRaw, $executeRaw: executeRaw } }))

describe('aiUnchargedLimit', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-28T15:59:50.000Z')) // 23:59:50 Beijing
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    queryRaw.mockReset()
    executeRaw.mockReset().mockResolvedValue(1)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it('computes per-plan and bonus-only daily limits for predict and transform', () => {
    // predict: max(600, 3 * dailyPredictLimit)
    expect(userDailyUnchargedLimit('predict', 0)).toBe(600) // bonus-only
    expect(userDailyUnchargedLimit('predict', 150)).toBe(600) // trial
    expect(userDailyUnchargedLimit('predict', 300)).toBe(900) // Lite
    expect(userDailyUnchargedLimit('predict', 1200)).toBe(3600) // Pro
    expect(userDailyUnchargedLimit('predict', 3500)).toBe(10500) // Max

    // transform: max(30, 1 * dailyTransformLimit)
    expect(userDailyUnchargedLimit('transform', 0)).toBe(30) // bonus-only
    expect(userDailyUnchargedLimit('transform', 10)).toBe(30) // trial
    expect(userDailyUnchargedLimit('transform', 20)).toBe(30) // Lite
    expect(userDailyUnchargedLimit('transform', 80)).toBe(80) // Pro
    expect(userDailyUnchargedLimit('transform', 250)).toBe(250) // Max
  })

  it('computes site-wide daily uncharged caps from existing global cap env vars', () => {
    vi.stubEnv('AI_GLOBAL_DAILY_PREDICT_CAP', '')
    vi.stubEnv('AI_GLOBAL_DAILY_TRANSFORM_CAP', '')
    expect(globalDailyUnchargedLimit('predict')).toBe(150_000)
    expect(globalDailyUnchargedLimit('transform')).toBe(5_000)

    vi.stubEnv('AI_GLOBAL_DAILY_PREDICT_CAP', '1000')
    vi.stubEnv('AI_GLOBAL_DAILY_TRANSFORM_CAP', '200')
    expect(globalDailyUnchargedLimit('predict')).toBe(3_000)
    expect(globalDailyUnchargedLimit('transform')).toBe(200)
  })

  it('uses Beijing calendar day windowStart and returns 429 or 503 with next Beijing midnight resetAt', async () => {
    const now = new Date('2026-12-28T15:59:50.000Z')
    const expectedResetAt = aiCalendar(now).resetAt
    const expectedWindowStart = new Date(expectedResetAt.getTime() - 86_400_000)
    expect(expectedWindowStart.toISOString()).toBe('2026-12-27T16:00:00.000Z')
    expect(expectedResetAt.toISOString()).toBe('2026-12-28T16:00:00.000Z')

    queryRaw
      .mockResolvedValueOnce([{ count: 601, windowStart: expectedWindowStart }])
      .mockResolvedValueOnce([{ count: 10, windowStart: expectedWindowStart }])

    const reservation = await reserveAiUnchargedCall(7, 'predict', now)
    expect(reservation).not.toBeNull()
    expect(reservation?.windowStart).toEqual(expectedWindowStart)
    expect(reservation?.resetAt).toEqual(expectedResetAt)

    const userRejection = checkUnchargedReservation(reservation!, 150, now.getTime())
    expect(userRejection).toEqual({
      status: 429,
      body: {
        error: UNCHARGED_LIMIT_EXCEEDED_ERROR,
        code: UNCHARGED_LIMIT_EXCEEDED_CODE,
        resetAt: expectedResetAt,
      },
      retryAfterSec: 10,
    })

    // Same count is still allowed on Lite (900)
    expect(checkUnchargedReservation(reservation!, 300, now.getTime())).toBeNull()

    // Site-wide uncharged limit returns 503 GLOBAL_BUDGET_EXCEEDED
    const globalRejection = checkUnchargedReservation(
      { ...reservation!, userCount: 1, globalCount: 150_001, globalLimit: 150_000 },
      3500,
      now.getTime(),
    )
    expect(globalRejection).toEqual({
      status: 503,
      body: {
        error: '今日全站 AI 调用已达到安全预算上限，请明日再试',
        code: 'GLOBAL_BUDGET_EXCEEDED',
        resetAt: expectedResetAt,
      },
      retryAfterSec: 10,
    })
  })

  it('releases both user and global keys scoped to windowStart and returns null on storage failure', async () => {
    const windowStart = new Date('2026-12-27T16:00:00.000Z')
    await releaseAiUnchargedCall(7, 'predict', windowStart)
    expect(executeRaw).toHaveBeenCalledTimes(2)
    expect(executeRaw).toHaveBeenNthCalledWith(1, expect.any(Array), userUnchargedKey('predict', 7), windowStart)
    expect(executeRaw).toHaveBeenNthCalledWith(2, expect.any(Array), globalUnchargedKey('predict'), windowStart)

    queryRaw
      .mockResolvedValueOnce([{ count: 1, windowStart }])
      .mockRejectedValueOnce(new Error('DB down'))
    executeRaw.mockClear()
    const failed = await reserveAiUnchargedCall(7, 'predict', new Date('2026-12-28T15:59:50.000Z'))
    expect(failed).toBeNull()
    expect(executeRaw).toHaveBeenCalledTimes(1)
  })
})

const testDatabaseUrl = process.env.TEST_DATABASE_URL

describe.skipIf(!testDatabaseUrl)('aiUnchargedLimit real PostgreSQL SQL (Rules 6 & 7)', () => {
  it('enforces atomic concurrency and prevents post-midnight release from lowering new-day counts', async () => {
    const { PrismaClient } = await import('@prisma/client')
    const { PrismaPg } = await import('@prisma/adapter-pg')
    const { consumeRateLimit, decrementRateLimit, peekRateLimit, resetRateLimit } = await import('@/lib/sharedRateLimit')
    const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: testDatabaseUrl }) })
    queryRaw.mockImplementation(client.$queryRaw.bind(client))
    executeRaw.mockImplementation(client.$executeRaw.bind(client))
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5)

    const userId = Math.floor(Math.random() * 1_000_000) + 100_000
    const userKey = userUnchargedKey('transform', userId)
    const globalKey = globalUnchargedKey('transform')
    const isolatedKey = `test:ai:uncharged:${userId}:${randomUUID()}`
    const day1Now = new Date('2026-12-28T15:59:58.000Z') // 23:59:58 Beijing
    const day1 = aiCalendar(day1Now)
    const day1Start = new Date(day1.resetAt.getTime() - 86_400_000)
    const day2Now = new Date('2026-12-28T16:00:02.000Z') // 00:00:02 Beijing
    const day2 = aiCalendar(day2Now)
    const day2Start = new Date(day2.resetAt.getTime() - 86_400_000)

    try {
      // Rule 7: 40 concurrent reserveAiUnchargedCall calls for a trial transform user (limit 30) allow strictly 30
      const parallel = await Promise.all(
        Array.from({ length: 40 }, () => reserveAiUnchargedCall(userId, 'transform', day1Now)),
      )
      expect(parallel.every(r => r !== null)).toBe(true)
      const decisions = parallel.map(r => ({
        reservation: r!,
        rejection: checkUnchargedReservation(r!, 10, day1Now.getTime()),
      }))
      const allowed = decisions.filter(d => d.rejection === null)
      const rejected = decisions.filter(d => d.rejection !== null)
      expect(allowed).toHaveLength(30)
      expect(rejected).toHaveLength(10)
      expect(rejected.every(d => d.rejection?.status === 429 && d.rejection.body.code === UNCHARGED_LIMIT_EXCEEDED_CODE)).toBe(true)

      // Rollback the 10 rejected reservations -> count settles back to exact limit (30)
      await Promise.all(rejected.map(d => releaseAiUnchargedCall(userId, 'transform', d.reservation.windowStart)))
      await expect(peekRateLimit(userKey, { limit: 30, windowMs: 86_400_000, windowStart: day1Start }))
        .resolves.toMatchObject({ count: 30, allowed: false })
      await expect(peekRateLimit(globalKey, { limit: 5000, windowMs: 86_400_000, windowStart: day1Start }))
        .resolves.toMatchObject({ count: 30 })

      // Rule 6: charging all 30 calls on day 1 lowers net count back to 0
      await Promise.all(allowed.map(d => releaseAiUnchargedCall(userId, 'transform', d.reservation.windowStart)))
      await expect(peekRateLimit(userKey, { limit: 30, windowMs: 86_400_000, windowStart: day1Start }))
        .resolves.toMatchObject({ count: 0, allowed: true })
      await expect(peekRateLimit(globalKey, { limit: 5000, windowMs: 86_400_000, windowStart: day1Start }))
        .resolves.toMatchObject({ count: 0 })

      // Rule 6 (midnight): reserve at 23:59:58 (day1Start), two calls reserve on day 2 (day2Start),
      // then late claim from day 1 releases with day1Start -> must NOT lower day 2's count (user or global).
      const beforeMidnight = await reserveAiUnchargedCall(userId, 'transform', day1Now)
      expect(beforeMidnight?.windowStart).toEqual(day1Start)
      await reserveAiUnchargedCall(userId, 'transform', day2Now)
      await reserveAiUnchargedCall(userId, 'transform', day2Now)
      await expect(peekRateLimit(userKey, { limit: 30, windowMs: 86_400_000, windowStart: day2Start }))
        .resolves.toMatchObject({ count: 2 })
      await expect(peekRateLimit(globalKey, { limit: 5000, windowMs: 86_400_000, windowStart: day2Start }))
        .resolves.toMatchObject({ count: 2 })

      await releaseAiUnchargedCall(userId, 'transform', beforeMidnight!.windowStart)
      await expect(peekRateLimit(userKey, { limit: 30, windowMs: 86_400_000, windowStart: day2Start }))
        .resolves.toMatchObject({ count: 2 })
      await expect(peekRateLimit(globalKey, { limit: 5000, windowMs: 86_400_000, windowStart: day2Start }))
        .resolves.toMatchObject({ count: 2 })

      // Releasing with day2Start does lower day 2's count to 1
      await releaseAiUnchargedCall(userId, 'transform', day2Start)
      await expect(peekRateLimit(userKey, { limit: 30, windowMs: 86_400_000, windowStart: day2Start }))
        .resolves.toMatchObject({ count: 1 })
      await expect(peekRateLimit(globalKey, { limit: 5000, windowMs: 86_400_000, windowStart: day2Start }))
        .resolves.toMatchObject({ count: 1 })

      // Direct SQL check on isolated key for decrementRateLimit windowStart guard
      await consumeRateLimit(isolatedKey, { limit: 5, windowMs: 86_400_000, windowStart: day2Start })
      await decrementRateLimit(isolatedKey, { windowStart: day1Start })
      await expect(peekRateLimit(isolatedKey, { limit: 5, windowMs: 86_400_000, windowStart: day2Start }))
        .resolves.toMatchObject({ count: 1 })
      await decrementRateLimit(isolatedKey, { windowStart: day2Start })
      await expect(peekRateLimit(isolatedKey, { limit: 5, windowMs: 86_400_000, windowStart: day2Start }))
        .resolves.toMatchObject({ count: 0 })
    } finally {
      random.mockRestore()
      try {
        await resetRateLimit(userKey)
        await resetRateLimit(globalKey)
        await resetRateLimit(isolatedKey)
      } finally {
        await client.$disconnect()
      }
    }
  })
})
