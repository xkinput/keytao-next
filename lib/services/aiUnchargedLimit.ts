import { aiCalendar, globalDailyCap, type AiKind } from '@/lib/services/aiEntitlement'
import { consumeRateLimit, decrementRateLimit } from '@/lib/sharedRateLimit'

const DAY_MS = 86_400_000
const PREDICT_MIN_LIMIT = 600
const PREDICT_MULTIPLIER = 3
const TRANSFORM_MIN_LIMIT = 30
const TRANSFORM_MULTIPLIER = 1

export const UNCHARGED_LIMIT_EXCEEDED_CODE = 'UNCHARGED_LIMIT_EXCEEDED'
export const UNCHARGED_LIMIT_EXCEEDED_ERROR = '今日未完成的 AI 请求过多，请明天再试'

export interface UnchargedReservation {
  kind: AiKind
  userId: number
  windowStart: Date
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
    ? Math.max(PREDICT_MIN_LIMIT, safeDaily * PREDICT_MULTIPLIER)
    : Math.max(TRANSFORM_MIN_LIMIT, safeDaily * TRANSFORM_MULTIPLIER)
}

export function globalDailyUnchargedLimit(kind: AiKind): number {
  const base = globalDailyCap(kind)
  return kind === 'predict' ? base * PREDICT_MULTIPLIER : base * TRANSFORM_MULTIPLIER
}

/**
 * Atomically reserves one daily uncharged slot for both the user and the site-wide
 * bucket (keyed to the current Beijing calendar day). Runs in parallel with quota
 * and RPM checks so there is no extra DB round trip on the hot path.
 */
export async function reserveAiUnchargedCall(
  userId: number,
  kind: AiKind,
  now = new Date(),
): Promise<UnchargedReservation | null> {
  const { resetAt } = aiCalendar(now)
  const windowStart = new Date(resetAt.getTime() - DAY_MS)
  const globalLimit = globalDailyUnchargedLimit(kind)
  const userKey = userUnchargedKey(kind, userId)
  const globalKey = globalUnchargedKey(kind)

  const [userBucket, globalBucket] = await Promise.all([
    consumeRateLimit(userKey, {
      limit: Number.MAX_SAFE_INTEGER,
      windowMs: DAY_MS,
      windowStart,
    }).catch(() => null),
    consumeRateLimit(globalKey, {
      limit: globalLimit,
      windowMs: DAY_MS,
      windowStart,
    }).catch(() => null),
  ])

  if (!userBucket || !globalBucket) {
    if (userBucket) void decrementRateLimit(userKey, { windowStart }).catch(() => undefined)
    if (globalBucket) void decrementRateLimit(globalKey, { windowStart }).catch(() => undefined)
    return null
  }

  return {
    kind,
    userId,
    windowStart,
    resetAt,
    userCount: userBucket.count,
    globalCount: globalBucket.count,
    globalLimit,
  }
}

export function checkUnchargedReservation(
  reservation: UnchargedReservation,
  planDailyLimit?: number,
  nowMs = Date.now(),
): UnchargedLimitRejection | null {
  const retryAfterSec = Math.max(1, Math.ceil((reservation.resetAt.getTime() - nowMs) / 1000))
  if (reservation.globalCount > reservation.globalLimit) {
    return {
      status: 503,
      body: {
        error: '今日全站 AI 调用已达到安全预算上限，请明日再试',
        code: 'GLOBAL_BUDGET_EXCEEDED',
        resetAt: reservation.resetAt,
      },
      retryAfterSec,
    }
  }
  const userLimit = userDailyUnchargedLimit(reservation.kind, planDailyLimit)
  if (reservation.userCount > userLimit) {
    return {
      status: 429,
      body: {
        error: UNCHARGED_LIMIT_EXCEEDED_ERROR,
        code: UNCHARGED_LIMIT_EXCEEDED_CODE,
        resetAt: reservation.resetAt,
      },
      retryAfterSec,
    }
  }
  return null
}

/**
 * Releases a previously reserved uncharged slot for the exact Beijing day bucket
 * (`windowStart`) so claims or completions after midnight never lower the new day's count.
 */
export async function releaseAiUnchargedCall(
  userId: number,
  kind: AiKind,
  windowStart: Date,
): Promise<void> {
  await Promise.all([
    decrementRateLimit(userUnchargedKey(kind, userId), { windowStart }),
    decrementRateLimit(globalUnchargedKey(kind), { windowStart }),
  ])
}
