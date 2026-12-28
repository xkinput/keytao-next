import { prisma } from '@/lib/prisma'

export interface RateLimitResult {
  allowed: boolean
  retryAfterMs: number
  count: number
}

type RateLimitOptions = { limit: number; windowMs: number; windowStart?: Date }
type Bucket = { windowStart: Date; count: number }

function getWindowStart(now: number, { windowMs, windowStart }: RateLimitOptions) {
  return windowStart ?? new Date(Math.floor(now / windowMs) * windowMs)
}

export async function consumeRateLimit(key: string, opts: RateLimitOptions): Promise<RateLimitResult> {
  const now = Date.now()
  const windowStart = getWindowStart(now, opts)
  const [bucket] = await prisma.$queryRaw<Bucket[]>`
    INSERT INTO "rate_limit_buckets" ("key", "windowStart", "count")
    VALUES (${key}, ${windowStart}, 1)
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE
        WHEN "rate_limit_buckets"."windowStart" < EXCLUDED."windowStart" THEN 1
        ELSE "rate_limit_buckets"."count" + 1
      END,
      "windowStart" = GREATEST("rate_limit_buckets"."windowStart", EXCLUDED."windowStart")
    RETURNING "count", "windowStart"
  `

  // ponytail: Cleanup is probabilistic; add a cron if the table grows.
  if (Math.random() < 0.01) {
    void Promise.resolve().then(() => prisma.$executeRaw`
      DELETE FROM "rate_limit_buckets"
      WHERE "key" IN (
        SELECT "key" FROM "rate_limit_buckets"
        WHERE "windowStart" < now() - interval '2 days'
        FOR UPDATE SKIP LOCKED
      )
    `).catch(() => {})
  }

  const allowed = bucket.count <= opts.limit
  return {
    allowed,
    count: bucket.count,
    retryAfterMs: allowed ? 0 : bucket.windowStart.getTime() + opts.windowMs - now,
  }
}

export async function peekRateLimit(key: string, opts: RateLimitOptions): Promise<RateLimitResult> {
  const now = Date.now()
  const windowStart = getWindowStart(now, opts)
  const [bucket] = await prisma.$queryRaw<Bucket[]>`
    SELECT "count", "windowStart" FROM "rate_limit_buckets"
    WHERE "key" = ${key} AND "windowStart" >= ${windowStart}
  `
  const count = bucket?.count ?? 0
  const allowed = count < opts.limit
  return {
    allowed,
    count,
    retryAfterMs: allowed ? 0 : (bucket?.windowStart ?? windowStart).getTime() + opts.windowMs - now,
  }
}

export async function resetRateLimit(key: string): Promise<void> {
  await prisma.$executeRaw`DELETE FROM "rate_limit_buckets" WHERE "key" = ${key}`
}

export async function decrementRateLimit(key: string, opts?: { windowStart?: Date }): Promise<void> {
  if (opts?.windowStart) {
    await prisma.$executeRaw`
      UPDATE "rate_limit_buckets"
      SET "count" = GREATEST(0, "count" - 1)
      WHERE "key" = ${key} AND "count" > 0 AND "windowStart" = ${opts.windowStart}
    `
    return
  }
  await prisma.$executeRaw`
    UPDATE "rate_limit_buckets"
    SET "count" = GREATEST(0, "count" - 1)
    WHERE "key" = ${key} AND "count" > 0
  `
}
