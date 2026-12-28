import { prisma } from '@/lib/prisma'
import { aiCalendar, globalDailyCap, type AiKind } from '@/lib/services/aiEntitlement'
import { decrementRateLimit } from '@/lib/sharedRateLimit'

const DAY_MS = 86_400_000
const PREDICT_USER_MIN_LIMIT = 600
const PREDICT_USER_MULTIPLIER = 5
const PREDICT_GLOBAL_MULTIPLIER = 3
const TRANSFORM_USER_MIN_LIMIT = 30
const TRANSFORM_USER_MULTIPLIER = 1
const TRANSFORM_GLOBAL_MULTIPLIER = 1

export const UNCHARGED_LIMIT_EXCEEDED_CODE = 'UNCHARGED_LIMIT_EXCEEDED'
export const UNCHARGED_LIMIT_EXCEEDED_ERROR = '今日未完成的 AI 请求过多，请明天再试'

export interface UnchargedReservation {
  kind: AiKind
  userId: number
  windowStart: Date
  globalWindowStart: Date
  resetAt: Date
  userCount: number
  globalCount: number
  globalLimit: number
}

export type UnchargedLimitRejection =
  | {
      status: 503
      body: {
        error: string
        code: 'GLOBAL_BUDGET_EXCEEDED'
        resetAt: Date
      }
      retryAfterSec: number
    }
  | {
      status: 429
      body: {
        error: typeof UNCHARGED_LIMIT_EXCEEDED_ERROR
        code: typeof UNCHARGED_LIMIT_EXCEEDED_CODE
        resetAt: Date
      }
      retryAfterSec: number
    }

interface UnchargedBucketRow {
  key: string
  count: number
  windowStart: Date
}

export function userUnchargedKey(kind: AiKind, userId: number): string {
  return `ai:${kind}:uncharged:${userId}`
}

export function globalUnchargedKey(kind: AiKind): string {
  return `ai:${kind}:uncharged:global`
}

export function userDailyUnchargedLimit(kind: AiKind, planDailyLimit?: number): number {
  const safeDaily = typeof planDailyLimit === 'number' && Number.isFinite(planDailyLimit) && planDailyLimit > 0
    ? planDailyLimit
    : 0
  return kind === 'predict'
    ? Math.max(PREDICT_USER_MIN_LIMIT, safeDaily * PREDICT_USER_MULTIPLIER)
    : Math.max(TRANSFORM_USER_MIN_LIMIT, safeDaily * TRANSFORM_USER_MULTIPLIER)
}

export function globalDailyUnchargedLimit(kind: AiKind): number {
  const base = globalDailyCap(kind)
  return kind === 'predict' ? base * PREDICT_GLOBAL_MULTIPLIER : base * TRANSFORM_GLOBAL_MULTIPLIER
}

/**
 * Atomically reserves one daily uncharged slot for both the user and the site-wide
 * bucket in a single SQL statement (always ordered user, then site) so the DB pool
 * uses one connection and concurrent requests never lock in opposite order.
 */
export async function reserveAiUnchargedCall(
  userId: number,
  kind: AiKind,
  now = new Date(),
): Promise<UnchargedReservation | null> {
  const requestedWindowStart = new Date(aiCalendar(now).resetAt.getTime() - DAY_MS)
  const globalLimit = globalDailyUnchargedLimit(kind)
  const userKey = userUnchargedKey(kind, userId)
  const globalKey = globalUnchargedKey(kind)

  const rows = await prisma.$queryRaw<UnchargedBucketRow[]>`
    INSERT INTO "rate_limit_buckets" ("key", "windowStart", "count")
    VALUES (${userKey}, ${requestedWindowStart}, 1), (${globalKey}, ${requestedWindowStart}, 1)
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE
        WHEN "rate_limit_buckets"."windowStart" < EXCLUDED."windowStart" THEN 1
        ELSE "rate_limit_buckets"."count" + 1
      END,
      "windowStart" = GREATEST("rate_limit_buckets"."windowStart", EXCLUDED."windowStart")
    RETURNING "key", "count", "windowStart"
  `.catch(() => null)

  if (!rows) return null
  const userRow = rows.find(row => row.key === userKey)
  const globalRow = rows.find(row => row.key === globalKey)
  if (!userRow || !globalRow) return null

  const windowStart = new Date(userRow.windowStart.getTime())
  const globalWindowStart = new Date(globalRow.windowStart.getTime())
  return {
    kind,
    userId,
    windowStart,
    globalWindowStart,
    resetAt: new Date(windowStart.getTime() + DAY_MS),
    userCount: userRow.count,
    globalCount: globalRow.count,
    globalLimit,
  }
}

export function checkUnchargedReservation(
  reservation: UnchargedReservation,
  planDailyLimit?: number,
  nowMs = Date.now(),
): UnchargedLimitRejection | null {
  if (reservation.globalCount > reservation.globalLimit) {
    const resetAt = new Date(reservation.globalWindowStart.getTime() + DAY_MS)
    return {
      status: 503,
      body: {
        error: '今日全站 AI 调用已达到安全预算上限，请明日再试',
        code: 'GLOBAL_BUDGET_EXCEEDED',
        resetAt,
      },
      retryAfterSec: Math.max(1, Math.ceil((resetAt.getTime() - nowMs) / 1000)),
    }
  }
  const userLimit = userDailyUnchargedLimit(reservation.kind, planDailyLimit)
  if (reservation.userCount > userLimit) {
    const resetAt = new Date(reservation.windowStart.getTime() + DAY_MS)
    return {
      status: 429,
      body: {
        error: UNCHARGED_LIMIT_EXCEEDED_ERROR,
        code: UNCHARGED_LIMIT_EXCEEDED_CODE,
        resetAt,
      },
      retryAfterSec: Math.max(1, Math.ceil((resetAt.getTime() - nowMs) / 1000)),
    }
  }
  return null
}

// Released only for calls that were charged, or never got an answer from the model through no fault of the client.
export async function releaseAiUnchargedCall(
  userId: number,
  kind: AiKind,
  windowStart: Date,
  globalWindowStart: Date = windowStart,
): Promise<void> {
  await Promise.all([
    decrementRateLimit(userUnchargedKey(kind, userId), { windowStart }),
    decrementRateLimit(globalUnchargedKey(kind), { windowStart: globalWindowStart }),
  ])
}
