import { createHash } from 'node:crypto'

export interface GuardCheckResult {
  allowed: boolean
  retryAfterSec: number
  reason?: 'ip_banned' | 'ip_burst' | 'user_banned' | 'user_burst' | 'user_concurrency'
}

interface SlidingWindowConfig {
  max: number
  windowMs: number
  maxKeys: number
}

const REPEAT_WINDOW_MS = 10_000
const REPEAT_LIMIT = 3
const AUTH_FAILURE_WINDOW_MS = 5 * 60 * 1000
const AUTH_FAILURE_LIMIT = 12
const IP_BAN_MS = 5 * 60 * 1000
const USER_VIOLATION_WINDOW_MS = 5 * 60 * 1000
const USER_VIOLATION_LIMIT = 8
const USER_BAN_MS = 5 * 60 * 1000
const ABORT_REFUND_WINDOW_MS = 60_000
const ABORT_REFUND_LIMIT = 8

const ipBurstBuckets = new Map<string, number[]>()
const scopedIpBuckets = new Map<string, Map<string, number[]>>()
const userBurstBuckets = new Map<number, number[]>()
const repeatPayloadBuckets = new Map<string, number[]>()
const abortRefundBuckets = new Map<number, number[]>()
const ipAuthFailures = new Map<string, number[]>()
const ipBanUntil = new Map<string, number>()
const userViolations = new Map<number, number[]>()
const userBanUntil = new Map<number, number>()
const inFlightByUser = new Map<number, number>()

function pruneMapSize<K, V>(map: Map<K, V>, maxSize: number) {
  while (map.size > maxSize) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function consumeSlidingWindow<K>(
  store: Map<K, number[]>,
  key: K,
  now: number,
  config: SlidingWindowConfig,
): { allowed: boolean; retryAfterMs: number } {
  const prev = store.get(key)
  const active = prev ? prev.filter(ts => now - ts < config.windowMs) : []
  if (active.length >= config.max) {
    store.set(key, active)
    const retryAfterMs = Math.max(1000, config.windowMs - (now - active[0]))
    return { allowed: false, retryAfterMs }
  }
  active.push(now)
  store.delete(key)
  store.set(key, active)
  pruneMapSize(store, config.maxKeys)
  return { allowed: true, retryAfterMs: 0 }
}

function recordStrike<K>(
  strikes: Map<K, number[]>,
  bans: Map<K, number>,
  key: K,
  now: number,
  windowMs: number,
  limit: number,
  banMs: number,
) {
  const prev = strikes.get(key)
  const active = prev ? prev.filter(ts => now - ts < windowMs) : []
  active.push(now)
  strikes.delete(key)
  strikes.set(key, active)
  pruneMapSize(strikes, 10_000)
  if (active.length >= limit) {
    bans.delete(key)
    bans.set(key, now + banMs)
    pruneMapSize(bans, 10_000)
    strikes.delete(key)
  }
}

function activeBanRemainingMs<K>(bans: Map<K, number>, key: K, now: number): number {
  const until = bans.get(key)
  if (until === undefined) return 0
  if (until <= now) {
    bans.delete(key)
    return 0
  }
  return until - now
}

export function extractClientIp(request: Request): string {
  const trustCloudflare = process.env.TRUST_CLOUDFLARE_IP === '1'
  const trustVercel = process.env.VERCEL === '1'
  const candidates = [
    trustCloudflare ? request.headers.get('cf-connecting-ip') : null,
    trustVercel ? request.headers.get('x-vercel-forwarded-for')?.split(',')[0] : null,
    request.headers.get('x-real-ip'),
    request.headers.get('x-forwarded-for')?.split(',')[0],
  ]
  for (const raw of candidates) {
    const trimmed = raw?.trim()
    if (trimmed && trimmed.length <= 64 && /^[0-9a-fA-F:.,]+$/.test(trimmed)) {
      return trimmed
    }
  }
  return ''
}

export function hashIp(ip: string): string {
  return createHash('sha256').update(ip).digest('hex').slice(0, 16)
}

export function checkPreAuthIpGuard(
  ip: string,
  options: { ipBurstMax: number; now?: number },
): GuardCheckResult {
  if (!ip) return { allowed: true, retryAfterSec: 0 }
  const now = options.now ?? Date.now()
  const banRemaining = activeBanRemainingMs(ipBanUntil, ip, now)
  if (banRemaining > 0) {
    return { allowed: false, retryAfterSec: Math.ceil(banRemaining / 1000), reason: 'ip_banned' }
  }
  const burst = consumeSlidingWindow(ipBurstBuckets, ip, now, {
    max: options.ipBurstMax,
    windowMs: 5_000,
    maxKeys: 10_000,
  })
  if (!burst.allowed) {
    return {
      allowed: false,
      retryAfterSec: Math.ceil(burst.retryAfterMs / 1000),
      reason: 'ip_burst',
    }
  }
  return { allowed: true, retryAfterSec: 0 }
}

export function recordAuthFailure(ip: string, now = Date.now()) {
  if (!ip) return
  recordStrike(ipAuthFailures, ipBanUntil, ip, now, AUTH_FAILURE_WINDOW_MS, AUTH_FAILURE_LIMIT, IP_BAN_MS)
}

export function checkUserBurstAndBan(
  userId: number,
  options: { userBurstMax: number; now?: number },
): GuardCheckResult {
  const now = options.now ?? Date.now()
  const banRemaining = activeBanRemainingMs(userBanUntil, userId, now)
  if (banRemaining > 0) {
    return { allowed: false, retryAfterSec: Math.ceil(banRemaining / 1000), reason: 'user_banned' }
  }
  const burst = consumeSlidingWindow(userBurstBuckets, userId, now, {
    max: options.userBurstMax,
    windowMs: 5_000,
    maxKeys: 10_000,
  })
  if (!burst.allowed) {
    recordUserViolation(userId, now)
    return {
      allowed: false,
      retryAfterSec: Math.ceil(burst.retryAfterMs / 1000),
      reason: 'user_burst',
    }
  }
  return { allowed: true, retryAfterSec: 0 }
}

export function recordUserViolation(userId: number, now = Date.now()) {
  recordStrike(
    userViolations,
    userBanUntil,
    userId,
    now,
    USER_VIOLATION_WINDOW_MS,
    USER_VIOLATION_LIMIT,
    USER_BAN_MS,
  )
}

export function acquireUserSlot(userId: number, maxConcurrent: number): boolean {
  const active = inFlightByUser.get(userId) ?? 0
  if (active >= maxConcurrent) {
    recordUserViolation(userId)
    return false
  }
  inFlightByUser.set(userId, active + 1)
  return true
}

export function releaseUserSlot(userId: number) {
  const active = inFlightByUser.get(userId) ?? 0
  if (active <= 1) {
    inFlightByUser.delete(userId)
  } else {
    inFlightByUser.set(userId, active - 1)
  }
}

export function checkDuplicateSpam(
  userId: number,
  context: string,
  composing?: { input: string; candidates: readonly string[] },
  now = Date.now(),
): GuardCheckResult {
  const payload = composing
    ? `${userId}\0${context}\0${composing.input}\0${composing.candidates.join('\x1f')}`
    : `${userId}\0${context}`
  const key = createHash('sha256').update(payload).digest('base64url')
  const result = consumeSlidingWindow(repeatPayloadBuckets, key, now, {
    max: REPEAT_LIMIT,
    windowMs: REPEAT_WINDOW_MS,
    maxKeys: 4_096,
  })
  if (!result.allowed) {
    recordUserViolation(userId, now)
    return {
      allowed: false,
      retryAfterSec: Math.ceil(result.retryAfterMs / 1000),
      reason: 'user_burst',
    }
  }
  return { allowed: true, retryAfterSec: 0 }
}

export function allowAbortRefund(userId: number, now = Date.now()): boolean {
  const result = consumeSlidingWindow(abortRefundBuckets, userId, now, {
    max: ABORT_REFUND_LIMIT,
    windowMs: ABORT_REFUND_WINDOW_MS,
    maxKeys: 10_000,
  })
  if (!result.allowed) {
    recordUserViolation(userId, now)
    return false
  }
  return true
}

export function checkIpSlidingWindowLimit(
  namespace: string,
  ip: string,
  options: { max: number; windowMs: number; maxKeys?: number; now?: number },
): GuardCheckResult {
  if (!ip) return { allowed: true, retryAfterSec: 0 }
  let store = scopedIpBuckets.get(namespace)
  if (!store) {
    store = new Map<string, number[]>()
    scopedIpBuckets.set(namespace, store)
  }
  const now = options.now ?? Date.now()
  const result = consumeSlidingWindow(store, ip, now, {
    max: options.max,
    windowMs: options.windowMs,
    maxKeys: options.maxKeys ?? 10_000,
  })
  if (!result.allowed) {
    return {
      allowed: false,
      retryAfterSec: Math.ceil(result.retryAfterMs / 1000),
      reason: 'ip_burst',
    }
  }
  return { allowed: true, retryAfterSec: 0 }
}

export function resetPredictionGuardState() {
  ipBurstBuckets.clear()
  scopedIpBuckets.clear()
  userBurstBuckets.clear()
  repeatPayloadBuckets.clear()
  abortRefundBuckets.clear()
  ipAuthFailures.clear()
  ipBanUntil.clear()
  userViolations.clear()
  userBanUntil.clear()
  inFlightByUser.clear()
}
