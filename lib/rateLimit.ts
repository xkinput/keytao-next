// In-memory rate limiter: requests per second and key (sliding window), 2 unless the caller allows more
// ponytail: Per-instance memory only. Move to a shared store for real brute-force protection.
const requestTimestamps = new Map<string, number[]>()

const WINDOW_MS = 1000
const MAX_REQUESTS = 2

let cleanupTimer: ReturnType<typeof setInterval> | undefined

function removeExpiredKeys() {
  const now = Date.now()
  for (const [key, timestamps] of requestTimestamps) {
    if (timestamps.every(t => now - t >= WINDOW_MS)) {
      requestTimestamps.delete(key)
    }
  }

  if (requestTimestamps.size === 0) {
    clearInterval(cleanupTimer)
    cleanupTimer = undefined
  }
}

export function checkRateLimit(key: string, maxRequests = MAX_REQUESTS): { allowed: boolean; retryAfterMs: number } {
  const now = Date.now()
  const previousTimestamps = requestTimestamps.get(key)
  const timestamps = previousTimestamps?.filter(t => now - t < WINDOW_MS) ?? []

  if (previousTimestamps && timestamps.length === 0) {
    requestTimestamps.delete(key)
  }

  if (timestamps.length >= maxRequests) {
    const retryAfterMs = WINDOW_MS - (now - timestamps[0])
    return { allowed: false, retryAfterMs }
  }

  timestamps.push(now)
  requestTimestamps.set(key, timestamps)
  cleanupTimer ??= setInterval(removeExpiredKeys, WINDOW_MS).unref()
  return { allowed: true, retryAfterMs: 0 }
}
