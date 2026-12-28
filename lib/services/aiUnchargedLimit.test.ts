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

  it('computes per-plan and bonus-only daily limits for predict (max(600, 5x)) and transform (max(30, 1x))', () => {
    // predict: max(600, 5 * dailyPredictLimit)
    expect(userDailyUnchargedLimit('predict', 0)).toBe(600) // bonus-only
    expect(userDailyUnchargedLimit('predict', 150)).toBe(750) // trial
    expect(userDailyUnchargedLimit('predict', 300)).toBe(1500) // Lite
    expect(userDailyUnchargedLimit('predict', 1200)).toBe(6000) // Pro
    expect(userDailyUnchargedLimit('predict', 3500)).toBe(17500) // Max

    // transform: max(30, 1 * dailyTransformLimit)
    expect(userDailyUnchargedLimit('transform', 0)).toBe(30) // bonus-only
    expect(userDailyUnchargedLimit('transform', 10)).toBe(30) // trial
    expect(userDailyUnchargedLimit('transform', 20)).toBe(30) // Lite
    expect(userDailyUnchargedLimit('transform', 80)).toBe(80) // Pro
    expect(userDailyUnchargedLimit('transform', 250)).toBe(250) // Max
  })

  it('computes site-wide daily uncharged caps (3x predict, 1x transform) from existing global cap env vars', () => {
    vi.stubEnv('AI_GLOBAL_DAILY_PREDICT_CAP', '')
    vi.stubEnv('AI_GLOBAL_DAILY_TRANSFORM_CAP', '')
    expect(globalDailyUnchargedLimit('predict')).toBe(150_000)
    expect(globalDailyUnchargedLimit('transform')).toBe(5_000)

    vi.stubEnv('AI_GLOBAL_DAILY_PREDICT_CAP', '1000')
    vi.stubEnv('AI_GLOBAL_DAILY_TRANSFORM_CAP', '200')
    expect(globalDailyUnchargedLimit('predict')).toBe(3_000)
    expect(globalDailyUnchargedLimit('transform')).toBe(200)
  })

  it('reserves both user and global counters in one SQL statement (user first, then global) and honors DB-returned windowStart', async () => {
    const now = new Date('2026-12-28T15:59:50.000Z')
    const expectedResetAt = aiCalendar(now).resetAt
    const expectedWindowStart = new Date(expectedResetAt.getTime() - 86_400_000)
    expect(expectedWindowStart.toISOString()).toBe('2026-12-27T16:00:00.000Z')
    expect(expectedResetAt.toISOString()).toBe('2026-12-28T16:00:00.000Z')

    queryRaw.mockResolvedValueOnce([
      { key: userUnchargedKey('predict', 7), count: 751, windowStart: expectedWindowStart },
      { key: globalUnchargedKey('predict'), count: 10, windowStart: expectedWindowStart },
    ])

    const reservation = await reserveAiUnchargedCall(7, 'predict', now)
    expect(queryRaw).toHaveBeenCalledTimes(1)
    const [sqlStrings, firstKey, firstWindow, secondKey, secondWindow] = queryRaw.mock.calls[0]
    expect(sqlStrings.join('?').replace(/\s+/g, ' ').trim()).toMatch(
      /^INSERT INTO "rate_limit_buckets" \("key", "windowStart", "count"\) VALUES \(\?, \?, 1\), \(\?, \?, 1\) ON CONFLICT \("key"\) DO UPDATE/,
    )
    expect(firstKey).toBe(userUnchargedKey('predict', 7))
    expect(firstWindow).toEqual(expectedWindowStart)
    expect(secondKey).toBe(globalUnchargedKey('predict'))
    expect(secondWindow).toEqual(expectedWindowStart)

    expect(reservation).not.toBeNull()
    expect(reservation?.windowStart).toEqual(expectedWindowStart)
    expect(reservation?.globalWindowStart).toEqual(expectedWindowStart)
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

    // Same count (751) is still allowed on Lite (1500)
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

  it('keeps the DB-returned windowStart when midnight rolls over during reservation (Finding 4)', async () => {
    const beforeMidnight = new Date('2026-12-28T15:59:59.999Z')
    const day1Start = new Date('2026-12-27T16:00:00.000Z')
    const day2Start = new Date('2026-12-28T16:00:00.000Z')

    // Another user already advanced global to Day 2 while this user's row is still Day 1
    queryRaw.mockResolvedValueOnce([
      { key: userUnchargedKey('predict', 7), count: 2, windowStart: day1Start },
      { key: globalUnchargedKey('predict'), count: 2, windowStart: day2Start },
    ])

    const reservation = await reserveAiUnchargedCall(7, 'predict', beforeMidnight)
    expect(reservation).not.toBeNull()
    expect(reservation?.windowStart).toEqual(day1Start)
    expect(reservation?.globalWindowStart).toEqual(day2Start)

    // When site-wide cap is hit with split windows (user on Day 1, global on Day 2),
    // 503 GLOBAL_BUDGET_EXCEEDED uses globalWindowStart (Day 3 midnight), not windowStart (Day 2 midnight).
    const globalRejection = checkUnchargedReservation(
      { ...reservation!, globalCount: reservation!.globalLimit + 1 },
      3500,
      beforeMidnight.getTime(),
    )
    expect(globalRejection).toEqual({
      status: 503,
      body: {
        error: '今日全站 AI 调用已达到安全预算上限，请明日再试',
        code: 'GLOBAL_BUDGET_EXCEEDED',
        resetAt: new Date(day2Start.getTime() + 86_400_000),
      },
      retryAfterSec: 86_401,
    })

    await releaseAiUnchargedCall(7, 'predict', reservation!.windowStart, reservation!.globalWindowStart)
    expect(executeRaw).toHaveBeenCalledTimes(2)
    expect(executeRaw).toHaveBeenNthCalledWith(1, expect.any(Array), userUnchargedKey('predict', 7), day1Start)
    expect(executeRaw).toHaveBeenNthCalledWith(2, expect.any(Array), globalUnchargedKey('predict'), day2Start)
  })

  it('returns null without partial cleanup when the single reservation query fails', async () => {
    queryRaw.mockRejectedValueOnce(new Error('DB down'))
    const failed = await reserveAiUnchargedCall(7, 'predict', new Date('2026-12-28T15:59:50.000Z'))
    expect(failed).toBeNull()
    expect(executeRaw).not.toHaveBeenCalled()
  })
})

const testDatabaseUrl = process.env.TEST_DATABASE_URL

describe.skipIf(!testDatabaseUrl)('aiUnchargedLimit real PostgreSQL SQL (Rules 3, 6 & 7)', () => {
  it('enforces single-user concurrency, multi-user site concurrency, and midnight rollover without leaks', async () => {
    const { PrismaClient } = await import('@prisma/client')
    const { PrismaPg } = await import('@prisma/adapter-pg')
    const { consumeRateLimit, decrementRateLimit, peekRateLimit, resetRateLimit } = await import('@/lib/sharedRateLimit')
    const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: testDatabaseUrl }) })
    queryRaw.mockImplementation(client.$queryRaw.bind(client))
    executeRaw.mockImplementation(client.$executeRaw.bind(client))
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5)

    const baseUserId = Math.floor(Math.random() * 1_000_000) + 100_000
    const userIds = [baseUserId, baseUserId + 1, baseUserId + 2]
    const userKey = userUnchargedKey('transform', baseUserId)
    const globalKey = globalUnchargedKey('transform')
    const isolatedKey = `test:ai:uncharged:${baseUserId}:${randomUUID()}`
    const day1Now = new Date('2026-12-28T15:59:58.000Z') // 23:59:58 Beijing
    const day1 = aiCalendar(day1Now)
    const day1Start = new Date(day1.resetAt.getTime() - 86_400_000)
    const day2Now = new Date('2026-12-28T16:00:02.000Z') // 00:00:02 Beijing
    const day2 = aiCalendar(day2Now)
    const day2Start = new Date(day2.resetAt.getTime() - 86_400_000)

    try {
      // 1. Parallel reservations of ONE user: 40 concurrent trial transform calls -> strictly 30 allowed
      const parallel = await Promise.all(
        Array.from({ length: 40 }, () => reserveAiUnchargedCall(baseUserId, 'transform', day1Now)),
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

      await Promise.all(rejected.map(d => releaseAiUnchargedCall(baseUserId, 'transform', d.reservation.windowStart, d.reservation.globalWindowStart)))
      await expect(peekRateLimit(userKey, { limit: 30, windowMs: 86_400_000, windowStart: day1Start }))
        .resolves.toMatchObject({ count: 30, allowed: false })
      await expect(peekRateLimit(globalKey, { limit: 5000, windowMs: 86_400_000, windowStart: day1Start }))
        .resolves.toMatchObject({ count: 30 })

      await Promise.all(allowed.map(d => releaseAiUnchargedCall(baseUserId, 'transform', d.reservation.windowStart, d.reservation.globalWindowStart)))
      await expect(peekRateLimit(userKey, { limit: 30, windowMs: 86_400_000, windowStart: day1Start }))
        .resolves.toMatchObject({ count: 0, allowed: true })
      await expect(peekRateLimit(globalKey, { limit: 5000, windowMs: 86_400_000, windowStart: day1Start }))
        .resolves.toMatchObject({ count: 0 })

      // 2. Parallel reservations of SEVERAL users against the site-wide cap (no deadlock, strictly 10 allowed)
      vi.stubEnv('AI_GLOBAL_DAILY_TRANSFORM_CAP', '10')
      const multiUserRequests = userIds.flatMap(uid => Array.from({ length: 5 }, () => uid))
      const multiResults = await Promise.all(
        multiUserRequests.map(uid => reserveAiUnchargedCall(uid, 'transform', day1Now)),
      )
      expect(multiResults.every(r => r !== null)).toBe(true)
      const multiDecisions = multiResults.map(r => ({
        reservation: r!,
        rejection: checkUnchargedReservation(r!, 80, day1Now.getTime()),
      }))
      const multiAllowed = multiDecisions.filter(d => d.rejection === null)
      const multiRejected = multiDecisions.filter(d => d.rejection !== null)
      expect(multiAllowed).toHaveLength(10)
      expect(multiRejected).toHaveLength(5)
      expect(multiRejected.every(d => d.rejection?.status === 503 && d.rejection.body.code === 'GLOBAL_BUDGET_EXCEEDED')).toBe(true)
      await Promise.all(multiDecisions.map(d => releaseAiUnchargedCall(
        d.reservation.userId,
        'transform',
        d.reservation.windowStart,
        d.reservation.globalWindowStart,
      )))
      await expect(peekRateLimit(globalKey, { limit: 10, windowMs: 86_400_000, windowStart: day1Start }))
        .resolves.toMatchObject({ count: 0 })
      vi.unstubAllEnvs()

      // 3. Midnight claim: prepare at 23:59:58 (day1Start), two calls reserve on day 2 (day2Start),
      // then late claim from day 1 releases with day1Start -> must NOT lower day 2's count.
      const beforeMidnight = await reserveAiUnchargedCall(baseUserId, 'transform', day1Now)
      expect(beforeMidnight?.windowStart).toEqual(day1Start)
      await reserveAiUnchargedCall(baseUserId, 'transform', day2Now)
      await reserveAiUnchargedCall(baseUserId, 'transform', day2Now)
      await expect(peekRateLimit(userKey, { limit: 30, windowMs: 86_400_000, windowStart: day2Start }))
        .resolves.toMatchObject({ count: 2 })
      await expect(peekRateLimit(globalKey, { limit: 5000, windowMs: 86_400_000, windowStart: day2Start }))
        .resolves.toMatchObject({ count: 2 })

      await releaseAiUnchargedCall(baseUserId, 'transform', beforeMidnight!.windowStart, beforeMidnight!.globalWindowStart)
      await expect(peekRateLimit(userKey, { limit: 30, windowMs: 86_400_000, windowStart: day2Start }))
        .resolves.toMatchObject({ count: 2 })
      await expect(peekRateLimit(globalKey, { limit: 5000, windowMs: 86_400_000, windowStart: day2Start }))
        .resolves.toMatchObject({ count: 2 })

      // 4. Finding 4 midnight reservation race: Day 2 is already in DB, late request passes day1Now ->
      // DB returns day2Start, so releasing that reservation lowers Day 2 cleanly (no +1 leak).
      const lateRace = await reserveAiUnchargedCall(baseUserId, 'transform', day1Now)
      expect(lateRace?.windowStart).toEqual(day2Start)
      expect(lateRace?.globalWindowStart).toEqual(day2Start)
      await expect(peekRateLimit(userKey, { limit: 30, windowMs: 86_400_000, windowStart: day2Start }))
        .resolves.toMatchObject({ count: 3 })
      await releaseAiUnchargedCall(baseUserId, 'transform', lateRace!.windowStart, lateRace!.globalWindowStart)
      await expect(peekRateLimit(userKey, { limit: 30, windowMs: 86_400_000, windowStart: day2Start }))
        .resolves.toMatchObject({ count: 2 })
      await expect(peekRateLimit(globalKey, { limit: 5000, windowMs: 86_400_000, windowStart: day2Start }))
        .resolves.toMatchObject({ count: 2 })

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
        await Promise.all([
          ...userIds.map(uid => resetRateLimit(userUnchargedKey('transform', uid))),
          resetRateLimit(globalKey),
          resetRateLimit(isolatedKey),
        ])
      } finally {
        await client.$disconnect()
      }
    }
  })
})
