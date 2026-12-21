/**
 * In-memory warm-instance protection for bot polling endpoints against
 * serverless Postgres (Neon auto-suspends after 5 minutes of inactivity).
 *
 * - Empty-queue cache: avoids waking Neon on every poll when a warm instance
 *   recently observed an empty queue.
 * - DB-unavailable circuit breaker: stops hammering Neon (and returns 503 with
 *   Retry-After) when Postgres is over quota or unreachable.
 *
 * Both windows default to 0 in NODE_ENV === 'test' so unit/contract tests stay
 * deterministic unless explicitly overridden via env vars.
 */

const DEFAULT_PROD_EMPTY_CACHE_MS = 15 * 60_000
const DEFAULT_PROD_ERROR_COOLDOWN_MS = 15 * 60_000

const emptyUntilByKey = new Map<string, number>()
let dbOutageUntil = 0

function readWindowMs(envName: string, prodDefaultMs: number): number {
  const raw = process.env[envName]
  if (raw !== undefined && raw.trim() !== '') {
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed)
  }
  return process.env.NODE_ENV === 'test' ? 0 : prodDefaultMs
}

export function getBotPollEmptyCacheMs(): number {
  return readWindowMs('BOT_POLL_EMPTY_CACHE_MS', DEFAULT_PROD_EMPTY_CACHE_MS)
}

export function getBotPollErrorCooldownMs(): number {
  return readWindowMs('BOT_POLL_ERROR_COOLDOWN_MS', DEFAULT_PROD_ERROR_COOLDOWN_MS)
}

export function isDatabaseUnavailableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const record = error as {
    code?: unknown
    message?: unknown
    meta?: { code?: unknown; message?: unknown }
  }
  const code = typeof record.code === 'string' ? record.code : ''
  const metaCode = typeof record.meta?.code === 'string' ? record.meta.code : ''
  if (
    code === 'P1001' ||
    code === 'P1002' ||
    code === 'P1017' ||
    code === 'P2024' ||
    metaCode === '53000' ||
    metaCode === '53300' ||
    metaCode === '57P01'
  ) {
    return true
  }
  const message = `${typeof record.message === 'string' ? record.message : ''} ${
    typeof record.meta?.message === 'string' ? record.meta.message : ''
  }`.toLowerCase()
  return (
    message.includes('exceeded the quota') ||
    message.includes('code: 53000') ||
    message.includes("can't reach database server") ||
    message.includes('connection pool') ||
    message.includes('too many connections')
  )
}

export function getDbOutageRetryAfterSeconds(now = Date.now()): number | null {
  const remainingMs = dbOutageUntil - now
  if (remainingMs <= 0) return null
  return Math.max(1, Math.ceil(remainingMs / 1000))
}

export function recordDbOutage(now = Date.now()): number {
  const cooldownMs = getBotPollErrorCooldownMs()
  if (cooldownMs <= 0) return 900
  dbOutageUntil = Math.max(dbOutageUntil, now + cooldownMs)
  return Math.max(1, Math.ceil((dbOutageUntil - now) / 1000))
}

export function clearDbOutage(): void {
  dbOutageUntil = 0
}

export function getEmptyPollRetrySeconds(key: string, now = Date.now()): number | null {
  const until = emptyUntilByKey.get(key)
  if (!until || until <= now) {
    if (until) emptyUntilByKey.delete(key)
    return null
  }
  return Math.max(1, Math.ceil((until - now) / 1000))
}

export function recordEmptyPoll(key: string, now = Date.now()): void {
  const cacheMs = getBotPollEmptyCacheMs()
  if (cacheMs <= 0) return
  emptyUntilByKey.set(key, now + cacheMs)
}

export function invalidateEmptyPoll(key: string): void {
  emptyUntilByKey.delete(key)
}

export function resetBotPollGuard(): void {
  emptyUntilByKey.clear()
  dbOutageUntil = 0
}
