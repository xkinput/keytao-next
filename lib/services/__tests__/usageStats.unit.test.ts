import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), count: vi.fn() },
  dailyMetric: { upsert: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), aggregate: vi.fn(), groupBy: vi.fn() },
  dailyVisitor: { createMany: vi.fn(), count: vi.fn() },
  aiUsageDaily: { aggregate: vi.fn() },
  $transaction: vi.fn(),
  $executeRaw: vi.fn(),
  $queryRaw: vi.fn(),
}))

const { getSession } = vi.hoisted(() => ({ getSession: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: db }))
vi.mock('@/lib/auth', () => ({
  AuthInfrastructureError: class AuthInfrastructureError extends Error {},
  getSession,
}))

import {
  ADMIN_USAGE_CACHE_TTL_MS,
  MAX_DAILY_VISITORS_PER_DAY,
  deriveVisitorHash,
  getAdminUsageStats,
  isBotUserAgent,
  normalizeTrackedPath,
  parseInstallerKey,
  recordPageView,
  resetUsageStatsRuntimeState,
  verifyStatsIngestSecret,
} from '../usageStats'
import { resetPredictionGuardState } from '../aiPredictGuard'
import { POST as postView } from '@/app/api/stats/view/route'
import { POST as postDownload } from '@/app/api/stats/download/route'
import { GET as getAdminUsage } from '@/app/api/admin/usage/route'

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

let ipCounter = 1
function nextTestIp() {
  ipCounter += 1
  return `198.51.100.${(ipCounter % 250) + 1}`
}

beforeEach(() => {
  vi.resetAllMocks()
  resetUsageStatsRuntimeState()
  resetPredictionGuardState()
  db.$transaction.mockImplementation(async (fnOrOps: unknown) => {
    if (typeof fnOrOps === 'function') return (fnOrOps as (tx: typeof db) => unknown)(db)
    return fnOrOps
  })
  db.$executeRaw.mockResolvedValue(1)
  db.$queryRaw.mockResolvedValue([
    { total: 0, count: 0, paidUsers: 0, totalTrials: 0, trialPaidUsers: 0, endedUnpaidTrials: 0 },
  ])
  db.dailyMetric.upsert.mockResolvedValue({})
  db.dailyMetric.findFirst.mockResolvedValue(null)
  db.dailyMetric.findMany.mockResolvedValue([])
  db.dailyMetric.aggregate.mockResolvedValue({ _sum: { count: 0 } })
  db.dailyMetric.groupBy.mockResolvedValue([])
  db.dailyVisitor.createMany.mockResolvedValue({ count: 1 })
  db.dailyVisitor.count.mockResolvedValue(0)
  db.user.count.mockResolvedValue(0)
  db.aiUsageDaily.aggregate.mockResolvedValue({ _min: { dateKey: null } })
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('route collapsing and bot filtering', () => {
  it('collapses dynamic IDs, ignores /admin, and maps unknown routes to 其他', () => {
    expect(normalizeTrackedPath('/')).toBe('/')
    expect(normalizeTrackedPath('/install/')).toBe('/install')
    expect(normalizeTrackedPath('/install?tab=linux#top')).toBe('/install')
    expect(normalizeTrackedPath('/phrases/history')).toBe('/phrases/history')
    expect(normalizeTrackedPath('/market/abc123')).toBe('/market/[id]')
    expect(normalizeTrackedPath('/issues/42')).toBe('/issues/[id]')
    expect(normalizeTrackedPath('/batch/batch-uuid-1')).toBe('/batch/[id]')
    expect(normalizeTrackedPath('/pull-requests/99')).toBe('/pull-requests/[id]')

    expect(normalizeTrackedPath('/admin')).toBeNull()
    expect(normalizeTrackedPath('/admin/usage')).toBeNull()
    expect(normalizeTrackedPath('/admin/dashboard')).toBeNull()

    expect(normalizeTrackedPath('/something-unknown')).toBe('其他')
    expect(normalizeTrackedPath('/market/a/b')).toBe('其他')
    expect(normalizeTrackedPath('/market/../secret')).toBeNull()
    expect(normalizeTrackedPath('not-a-path')).toBeNull()
  })

  it('detects obvious bots while allowing real browser user agents', () => {
    expect(isBotUserAgent(BROWSER_UA)).toBe(false)
    expect(isBotUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1')).toBe(false)
    expect(isBotUserAgent('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)')).toBe(true)
    expect(isBotUserAgent('curl/8.4.0')).toBe(true)
    expect(isBotUserAgent('python-requests/2.31.0')).toBe(true)
    expect(isBotUserAgent('Mozilla/5.0 HeadlessChrome/130.0.0.0 Safari/537.36')).toBe(true)
    expect(isBotUserAgent('KeyTao-CDN-Sync/1.0')).toBe(true)
    expect(isBotUserAgent('')).toBe(true)
  })

  it('derives daily-rotating visitor hashes without storing raw IP', () => {
    const h1 = deriveVisitorHash('203.0.113.7', BROWSER_UA, '2027-01-01', 'test-secret')
    const h2 = deriveVisitorHash('203.0.113.7', BROWSER_UA, '2027-01-01', 'test-secret')
    const nextDay = deriveVisitorHash('203.0.113.7', BROWSER_UA, '2027-01-02', 'test-secret')
    const otherIp = deriveVisitorHash('203.0.113.8', BROWSER_UA, '2027-01-01', 'test-secret')

    expect(h1).toBe(h2)
    expect(h1).not.toBe(nextDay)
    expect(h1).not.toBe(otherIp)
    expect(h1).not.toContain('203.0.113.7')
    expect(h1).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('POST /api/stats/view', () => {
  function viewRequest(
    body: string,
    headers: Record<string, string> = {},
  ) {
    return new Request('https://keytao.rea.ink/api/stats/view', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://keytao.rea.ink',
        'sec-fetch-site': 'same-origin',
        'user-agent': BROWSER_UA,
        'x-real-ip': nextTestIp(),
        ...headers,
      },
      body,
    })
  }

  it('records valid same-origin views with collapsed routes and answers 204', async () => {
    const res = await postView(viewRequest(JSON.stringify({ path: '/market/theme-42' })))
    expect(res.status).toBe(204)
    expect(db.dailyMetric.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ kind: 'page', name: '/market/[id]', count: 1 }),
      }),
    )
    const visitorInserts = db.$executeRaw.mock.calls.filter(call =>
      Array.isArray(call[0]) && call[0].join(' ').includes('INSERT INTO "daily_visitors"'),
    )
    expect(visitorInserts).toHaveLength(1)
  })

  it('refuses bots, /admin, oversize bodies, and foreign origins while still returning 204', async () => {
    const botRes = await postView(
      viewRequest(JSON.stringify({ path: '/install' }), { 'user-agent': 'Googlebot/2.1' }),
    )
    expect(botRes.status).toBe(204)

    const adminRes = await postView(
      viewRequest(JSON.stringify({ path: '/admin/usage' })),
    )
    expect(adminRes.status).toBe(204)

    const oversizeRes = await postView(
      viewRequest(JSON.stringify({ path: '/install', pad: 'x'.repeat(600) })),
    )
    expect(oversizeRes.status).toBe(204)

    const foreignOriginRes = await postView(
      viewRequest(JSON.stringify({ path: '/install' }), {
        origin: 'https://evil.example',
        'sec-fetch-site': 'cross-site',
      }),
    )
    expect(foreignOriginRes.status).toBe(204)

    const missingOriginRes = await postView(
      new Request('https://keytao.rea.ink/api/stats/view', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': BROWSER_UA,
          'x-real-ip': nextTestIp(),
        },
        body: JSON.stringify({ path: '/install' }),
      }),
    )
    expect(missingOriginRes.status).toBe(204)

    expect(db.dailyMetric.upsert).not.toHaveBeenCalled()
    expect(db.dailyVisitor.createMany).not.toHaveBeenCalled()
    const visitorInserts = db.$executeRaw.mock.calls.filter(call =>
      Array.isArray(call[0]) && call[0].join(' ').includes('INSERT INTO "daily_visitors"'),
    )
    expect(visitorInserts).toHaveLength(0)
  })

  it('caps per-IP views at 30 per minute via bounded sliding window while returning 204', async () => {
    const floodIp = '198.51.100.251'
    for (let i = 0; i < 32; i++) {
      const res = await postView(
        viewRequest(JSON.stringify({ path: '/install' }), { 'x-real-ip': floodIp }),
      )
      expect(res.status).toBe(204)
    }
    expect(db.dailyMetric.upsert).toHaveBeenCalledTimes(30)
  })

  it('enforces the daily visitor cap with one DB count per day while continuing to count page views', async () => {
    expect(MAX_DAILY_VISITORS_PER_DAY).toBe(50_000)
    db.dailyVisitor.count.mockResolvedValueOnce(0)
    const now = new Date('2027-01-02T10:00:00+08:00')

    for (let i = 0; i < 4; i++) {
      await recordPageView({
        route: '/install',
        ip: `198.51.100.${10 + i}`,
        userAgent: `${BROWSER_UA} ${i}`,
        now,
        triggerGithubSync: false,
        maxDailyVisitors: 2,
      })
    }

    expect(db.dailyMetric.upsert).toHaveBeenCalledTimes(4)
    expect(db.dailyVisitor.count).toHaveBeenCalledTimes(1)
    const visitorInserts = db.$executeRaw.mock.calls.filter(call =>
      Array.isArray(call[0]) && call[0].join(' ').includes('INSERT INTO "daily_visitors"'),
    )
    expect(visitorInserts).toHaveLength(2)
  })
})

describe('POST /api/stats/download', () => {
  it('validates installer key patterns and timing-safe secret equality', () => {
    expect(parseInstallerKey('releases/app/v4.0.0/keytao-app-4.0.0-macos-arm64.dmg')).toEqual({
      tag: 'v4.0.0',
      version: '4.0.0',
      filename: 'keytao-app-4.0.0-macos-arm64.dmg',
      platform: 'macos',
    })
    expect(parseInstallerKey('releases/app/v4.0.0-alpha.6/keytao-app-4.0.0-alpha.6-linux-x64.deb')).toEqual({
      tag: 'v4.0.0-alpha.6',
      version: '4.0.0-alpha.6',
      filename: 'keytao-app-4.0.0-alpha.6-linux-x64.deb',
      platform: 'linux',
    })
    expect(parseInstallerKey('releases/app/v4.0.0/SHA256SUMS')).toBeNull()
    expect(parseInstallerKey('releases/app/index.json')).toBeNull()
    expect(parseInstallerKey('releases/app/v4.0.0/keytao-app-3.0.4-macos-arm64.dmg')).toBeNull()
    expect(parseInstallerKey('schemes/packages/keytao.zip')).toBeNull()

    expect(verifyStatsIngestSecret('top-secret', 'top-secret')).toBe(true)
    expect(verifyStatsIngestSecret('wrong', 'top-secret')).toBe(false)
    expect(verifyStatsIngestSecret(null, 'top-secret')).toBe(false)
  })

  it('returns 503 when secret is unset, 401 on bad secret, 400 on bad key, and 204 when valid', async () => {
    vi.stubEnv('STATS_INGEST_SECRET', '')
    const unsetRes = await postDownload(
      new Request('https://keytao.rea.ink/api/stats/download', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-stats-ingest-secret': 'abc' },
        body: JSON.stringify({
          key: 'releases/app/v4.0.0/keytao-app-4.0.0-windows-x64-setup.exe',
          client: 'web',
        }),
      }),
    )
    expect(unsetRes.status).toBe(503)

    vi.stubEnv('STATS_INGEST_SECRET', 'shared-ingest-secret')

    const badSecretRes = await postDownload(
      new Request('https://keytao.rea.ink/api/stats/download', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-stats-ingest-secret': 'nope' },
        body: JSON.stringify({
          key: 'releases/app/v4.0.0/keytao-app-4.0.0-windows-x64-setup.exe',
          client: 'web',
        }),
      }),
    )
    expect(badSecretRes.status).toBe(401)

    const badKeyRes = await postDownload(
      new Request('https://keytao.rea.ink/api/stats/download', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-stats-ingest-secret': 'shared-ingest-secret' },
        body: JSON.stringify({
          key: 'releases/app/v4.0.0/keytao-app-4.0.0-windows-x64-setup.exe.sha256',
          client: 'web',
        }),
      }),
    )
    expect(badKeyRes.status).toBe(400)

    const okRes = await postDownload(
      new Request('https://keytao.rea.ink/api/stats/download', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-stats-ingest-secret': 'shared-ingest-secret' },
        body: JSON.stringify({
          key: 'releases/app/v4.0.0/keytao-app-4.0.0-windows-x64-setup.exe',
          client: 'app',
        }),
      }),
    )
    expect(okRes.status).toBe(204)
    expect(db.dailyMetric.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          kind: 'download',
          name: '4.0.0|windows|app',
          count: 1,
        }),
      }),
    )
  })
})

describe('GET /api/admin/usage permissions and validation', () => {
  it('enforces admin permission (401 unauthenticated, 403 non-admin, 200 admin) and validates days', async () => {
    getSession.mockResolvedValueOnce(null)
    const unauth = await getAdminUsage(new Request('https://keytao.rea.ink/api/admin/usage?days=7'))
    expect(unauth.status).toBe(401)

    getSession.mockResolvedValueOnce({ id: 9 })
    db.user.findUnique.mockResolvedValueOnce({ id: 9, roles: [{ value: 'R:USER' }] })
    const forbidden = await getAdminUsage(new Request('https://keytao.rea.ink/api/admin/usage?days=7'))
    expect(forbidden.status).toBe(403)

    getSession.mockResolvedValueOnce({ id: 5 })
    db.user.findUnique.mockResolvedValueOnce({ id: 5, roles: [{ value: 'R:MANAGER' }] })
    const badDays = await getAdminUsage(new Request('https://keytao.rea.ink/api/admin/usage?days=14'))
    expect(badDays.status).toBe(400)

    getSession.mockResolvedValueOnce({ id: 5 })
    db.user.findUnique.mockResolvedValueOnce({ id: 5, roles: [{ value: 'R:ROOT' }] })
    const ok = await getAdminUsage(new Request('https://keytao.rea.ink/api/admin/usage?days=7'))
    expect(ok.status).toBe(200)
    const json = await ok.json()
    expect(json.days).toBe(7)
    expect(json.kpis).toBeDefined()
  })

  it('caches finished admin usage stats per days for 5 minutes and shares parallel in-flight work', async () => {
    expect(ADMIN_USAGE_CACHE_TTL_MS).toBe(5 * 60 * 1000)

    let releaseCount!: () => void
    const gate = new Promise<void>(resolve => {
      releaseCount = resolve
    })
    db.user.count.mockImplementationOnce(async () => {
      await gate
      return 12
    })

    const t0 = new Date('2027-01-02T12:00:00+08:00')
    const p1 = getAdminUsageStats({ days: 7, now: t0, skipExternalSync: true })
    const p2 = getAdminUsageStats({ days: 7, now: t0, skipExternalSync: true })
    releaseCount()
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.kpis.totalUsers).toBe(12)
    expect(r2.kpis.totalUsers).toBe(12)
    expect(db.user.count).toHaveBeenCalledTimes(1)

    // Within 5 minutes for the same days: served from memory cache
    const tWithin = new Date(t0.getTime() + 4 * 60 * 1000)
    const r3 = await getAdminUsageStats({ days: 7, now: tWithin, skipExternalSync: true })
    expect(r3.kpis.totalUsers).toBe(12)
    expect(db.user.count).toHaveBeenCalledTimes(1)

    // Different days value has its own cache slot
    db.user.count.mockResolvedValueOnce(15)
    const r30 = await getAdminUsageStats({ days: 30, now: tWithin, skipExternalSync: true })
    expect(r30.kpis.totalUsers).toBe(15)
    expect(db.user.count).toHaveBeenCalledTimes(2)

    // After 5 minutes: cache expires and recomputes
    db.user.count.mockResolvedValueOnce(18)
    const tExpired = new Date(t0.getTime() + ADMIN_USAGE_CACHE_TTL_MS + 1000)
    const rExpired = await getAdminUsageStats({ days: 7, now: tExpired, skipExternalSync: true })
    expect(rExpired.kpis.totalUsers).toBe(18)
    expect(db.user.count).toHaveBeenCalledTimes(3)

    // Verify SQL queries avoid correlated NOT EXISTS, use COUNT(*) on unique keys, and date-filter used_once
    const sqlQueries = db.$queryRaw.mock.calls
      .filter(call => Array.isArray(call[0]))
      .map(call => (call[0] as string[]).join(' '))
    expect(sqlQueries.some(q => /NOT\s+EXISTS/i.test(q))).toBe(false)
    expect(sqlQueries.some(q => /LEFT\s+JOIN\s+paid_users/i.test(q))).toBe(true)
    expect(sqlQueries.some(q => /COUNT\(\s*DISTINCT\s+"dateKey"\s*\)/i.test(q))).toBe(false)
    const usedOnceQuery = sqlQueries.find(q => /COUNT\(DISTINCT "userId"\)/i.test(q))
    expect(usedOnceQuery).toBeDefined()
    expect(usedOnceQuery).toContain('"dateKey" >=')
  })
})
