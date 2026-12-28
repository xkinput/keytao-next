import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { consumeRateLimit, decrementRateLimit, peekRateLimit, resetRateLimit } from './sharedRateLimit'

const { queryRaw, executeRaw } = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  executeRaw: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: { $queryRaw: queryRaw, $executeRaw: executeRaw } }))

describe('shared rate limit', () => {
  const key = 'test:user'
  const opts = { limit: 2, windowMs: 60_000 }
  const windowStart = new Date('2026-12-05T10:30:00.000Z')

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-05T10:30:10.250Z'))
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    queryRaw.mockReset()
    executeRaw.mockReset().mockResolvedValue(1)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('binds the fixed window and allows exactly up to the limit', async () => {
    queryRaw
      .mockResolvedValueOnce([{ count: 2, windowStart }])
      .mockResolvedValueOnce([{ count: 3, windowStart }])

    await expect(consumeRateLimit(key, opts)).resolves.toEqual({ allowed: true, count: 2, retryAfterMs: 0 })
    await expect(consumeRateLimit(key, opts)).resolves.toEqual({ allowed: false, count: 3, retryAfterMs: 49_750 })
    expect(queryRaw).toHaveBeenCalledTimes(2)
    expect(queryRaw).toHaveBeenNthCalledWith(1, expect.any(Array), key, windowStart)
    expect(executeRaw).not.toHaveBeenCalled()
  })

  it('uses an explicit start and honors a newer window returned by the database', async () => {
    const explicitStart = new Date('2026-12-05T10:29:30.000Z')
    queryRaw.mockResolvedValue([{ count: 3, windowStart }])

    await expect(consumeRateLimit(key, { ...opts, windowStart: explicitStart })).resolves.toMatchObject({
      allowed: false,
      retryAfterMs: 49_750,
    })
    expect(queryRaw).toHaveBeenCalledWith(expect.any(Array), key, explicitStart)
  })

  it('peeks without incrementing, ignoring absent or expired buckets and blocking at the limit', async () => {
    queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ count: 2, windowStart }])

    await expect(peekRateLimit(key, opts)).resolves.toEqual({ allowed: true, count: 0, retryAfterMs: 0 })
    await expect(peekRateLimit(key, opts)).resolves.toEqual({ allowed: false, count: 2, retryAfterMs: 49_750 })
    const [sql, boundKey, boundStart] = queryRaw.mock.calls[0]
    expect(sql.join('?').trim().replace(/\s+/g, ' ')).toMatch(/^SELECT .* WHERE "key" = \? AND "windowStart" >= \?/)
    expect(boundKey).toBe(key)
    expect(boundStart).toEqual(windowStart)
    expect(executeRaw).not.toHaveBeenCalled()
  })

  it('resets only the requested key', async () => {
    await expect(resetRateLimit(key)).resolves.toBeUndefined()

    const [sql, boundKey] = executeRaw.mock.calls[0]
    expect(sql.join('?')).toBe('DELETE FROM "rate_limit_buckets" WHERE "key" = ?')
    expect(boundKey).toBe(key)
  })

  it('decrements only the matching windowStart when provided', async () => {
    await expect(decrementRateLimit(key)).resolves.toBeUndefined()
    const [plainSql, plainKey] = executeRaw.mock.calls[0]
    expect(plainSql.join('?').trim().replace(/\s+/g, ' ')).toBe(
      'UPDATE "rate_limit_buckets" SET "count" = GREATEST(0, "count" - 1) WHERE "key" = ? AND "count" > 0',
    )
    expect(plainKey).toBe(key)

    await expect(decrementRateLimit(key, { windowStart })).resolves.toBeUndefined()
    const [windowedSql, windowedKey, boundWindowStart] = executeRaw.mock.calls[1]
    expect(windowedSql.join('?').trim().replace(/\s+/g, ' ')).toBe(
      'UPDATE "rate_limit_buckets" SET "count" = GREATEST(0, "count" - 1) WHERE "key" = ? AND "count" > 0 AND "windowStart" = ?',
    )
    expect(windowedKey).toBe(key)
    expect(boundWindowStart).toEqual(windowStart)
  })

  it('runs cleanup without waiting for it and ignores its failure', async () => {
    vi.mocked(Math.random).mockReturnValue(0)
    queryRaw.mockResolvedValue([{ count: 1, windowStart }])
    let rejectCleanup!: (error: Error) => void
    executeRaw.mockReturnValue(new Promise((_, reject) => { rejectCleanup = reject }))

    await expect(consumeRateLimit(key, opts)).resolves.toEqual({ allowed: true, count: 1, retryAfterMs: 0 })
    const cleanupSql = executeRaw.mock.calls[0][0].join('').replace(/\s+/g, ' ').trim()
    expect(cleanupSql).toContain('now() - interval \'2 days\'')
    expect(cleanupSql).toContain('FOR UPDATE SKIP LOCKED')
    rejectCleanup(new Error('cleanup failed'))
    executeRaw.mockImplementationOnce(() => { throw new Error('cleanup failed synchronously') })
    await expect(consumeRateLimit(key, opts)).resolves.toMatchObject({ allowed: true })
  })

  it('propagates errors from consume, peek and reset', async () => {
    const error = new Error('database unavailable')
    queryRaw.mockRejectedValue(error)
    executeRaw.mockRejectedValue(error)

    await expect(consumeRateLimit(key, opts)).rejects.toBe(error)
    await expect(peekRateLimit(key, opts)).rejects.toBe(error)
    await expect(resetRateLimit(key)).rejects.toBe(error)
  })
})

const testDatabaseUrl = process.env.TEST_DATABASE_URL

it.skipIf(!testDatabaseUrl)('allows exactly 5 of 20 concurrent consumes in PostgreSQL', async () => {
  const { PrismaClient } = await import('@prisma/client')
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: testDatabaseUrl }) })
  queryRaw.mockImplementation(client.$queryRaw.bind(client))
  executeRaw.mockImplementation(client.$executeRaw.bind(client))
  const key = `test:shared-rate-limit:${randomUUID()}`
  const opts = { limit: 5, windowMs: 60_000, windowStart: new Date() }
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.5)

  try {
    const results = await Promise.all(Array.from({ length: 20 }, () => consumeRateLimit(key, opts)))
    expect(results.filter(result => result.allowed)).toHaveLength(5)
    await expect(peekRateLimit(key, opts)).resolves.toMatchObject({ allowed: false, count: 20 })

    const nextWindow = { ...opts, windowStart: new Date(opts.windowStart.getTime() + opts.windowMs) }
    await expect(peekRateLimit(key, nextWindow)).resolves.toMatchObject({ allowed: true, count: 0 })
    await expect(consumeRateLimit(key, nextWindow)).resolves.toMatchObject({ allowed: true, count: 1 })
    await expect(consumeRateLimit(key, opts)).resolves.toMatchObject({ allowed: true, count: 2 })
    await expect(peekRateLimit(key, nextWindow)).resolves.toMatchObject({ allowed: true, count: 2 })
  } finally {
    random.mockRestore()
    try {
      await resetRateLimit(key)
    } finally {
      await client.$disconnect()
    }
  }
})
