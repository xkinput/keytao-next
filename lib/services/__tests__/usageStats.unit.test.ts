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
  ADMIN_USAGE_CACHE_MAX_ENTRIES,
  ADMIN_USAGE_CACHE_TTL_MS,
  GITHUB_REFRESH_INTERVAL_MS,
  MAX_DAILY_VISITORS_PER_DAY,
  buildUsagePeriod,
  deriveVisitorHash,
  getAdminUsageCacheSizeForTests,
  getAdminUsageStats,
  isBotUserAgent,
  normalizeTrackedPath,
  parseInstallerKey,
  recordPageView,
  resetUsageStatsRuntimeState,
  extractGithubDownloadCounts,
  syncCdnDownloads,
  syncGithubReleaseDownloads,
} from '../usageStats'
import { resetPredictionGuardState } from '../aiPredictGuard'
import { POST as postView } from '@/app/api/stats/view/route'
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

describe('download counts', () => {
  it('validates installer key patterns', () => {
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
  })

  it('takes our own copies of every installer out of the GitHub numbers', () => {
    const names = [
      'macos-arm64.dmg', 'macos-x86_64.dmg', 'macos.dmg', 'windows-x64-setup.exe',
      'linux-x64.deb', 'linux-x64.rpm', 'linux-arm64.deb', 'linux-arm64.rpm',
      'android-arm64-release.apk', 'android-arm-release.apk', 'android-x86_64-release.apk', 'ios-arm64-unsigned.ipa',
    ]
    const release = (assets: Array<[string, number]>) => [{
      tag_name: 'v4.0.0',
      assets: assets.map(([name, count]) => ({ name: `keytao-app-4.0.0-${name}`, size: 1, download_count: count })),
    }]
    const total = (json: unknown) =>
      extractGithubDownloadCounts(json)!.reduce((sum, row) => sum + row.count, 0)

    // Every file has two automatic downloads; people took five more Android packages.
    expect(total(release(names.map(name => [name, name.startsWith('android-arm64') ? 7 : 2])))).toBe(5)
    // Few installers: the least downloaded one proves nothing.
    expect(total(release([['macos-arm64.dmg', 3], ['linux-x64.deb', 2]]))).toBe(5)
  })

  it('reads CDN counts as absolute numbers, at most every five minutes, and only with the secret', async () => {
    const now = new Date('2027-01-02T12:00:00+08:00')
    const answer = (url: string) => {
      const day = new URL(url).searchParams.get('day')
      const downloads = day === '2027-01-02'
        ? [
            { key: 'releases/app/v4.0.0/keytao-app-4.0.0-macos-arm64.dmg', client: 'web', count: 3 },
            { key: 'releases/app/v4.0.0/keytao-app-4.0.0-macos-x86_64.dmg', client: 'web', count: 2 },
            { key: 'releases/app/v4.0.0/SHA256SUMS', client: 'web', count: 9 },
            { key: 'releases/app/v4.0.0/keytao-app-4.0.0-linux-x64.deb', client: 'app', count: -1 },
          ]
        : []
      return Response.json({ day, downloads })
    }
    const fetchMock = vi.fn(async (url: string | URL | Request) => answer(String(url)))
    const sync = (at: Date) => syncCdnDownloads({ now: at, fetchImpl: fetchMock as unknown as typeof fetch })

    vi.stubEnv('STATS_INGEST_SECRET', '')
    expect(await sync(now)).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()

    vi.stubEnv('STATS_INGEST_SECRET', 'shared')
    expect(await sync(now)).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(7)
    expect(db.dailyMetric.upsert).toHaveBeenCalledTimes(1)
    expect(db.dailyMetric.upsert).toHaveBeenCalledWith({
      where: { dateKey_kind_name: { dateKey: '2027-01-02', kind: 'download', name: '4.0.0|macos|web' } },
      create: { dateKey: '2027-01-02', kind: 'download', name: '4.0.0|macos|web', count: 5 },
      update: { count: 5 },
    })

    expect(await sync(new Date(now.getTime() + 60_000))).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(7)

    // After midnight the last day is read once more, so late downloads are kept.
    expect(await sync(new Date('2027-01-03T00:10:00+08:00'))).toBe(true)
    expect(fetchMock.mock.calls.slice(7).map(([url]) => String(url).slice(-10))).toEqual(['2027-01-02', '2027-01-03'])
  })

  it('keeps the stored numbers when the CDN cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.stubEnv('STATS_INGEST_SECRET', 'shared')
    const fetchImpl = vi.fn(async () => new Response('Not found', { status: 404 })) as unknown as typeof fetch
    expect(await syncCdnDownloads({ now: new Date('2027-01-02T12:00:00+08:00'), fetchImpl })).toBe(false)
    expect(db.dailyMetric.upsert).not.toHaveBeenCalled()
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

  it('validates month query parameters (both days+month, malformed, future, before first)', async () => {
    const authAdmin = () => {
      getSession.mockResolvedValueOnce({ id: 5 })
      db.user.findUnique.mockResolvedValueOnce({ id: 5, roles: [{ value: 'R:ROOT' }] })
    }

    authAdmin()
    const both = await getAdminUsage(new Request('https://keytao.rea.ink/api/admin/usage?days=7&month=2027-01'))
    expect(both.status).toBe(400)

    for (const bad of ['', '2027-1', '2027-00', '2027-13', '2027-01-02', 'bad']) {
      authAdmin()
      const res = await getAdminUsage(new Request(`https://keytao.rea.ink/api/admin/usage?month=${bad}`))
      expect(res.status).toBe(400)
    }

    authAdmin()
    const future = await getAdminUsage(new Request('https://keytao.rea.ink/api/admin/usage?month=2099-01'))
    expect(future.status).toBe(400)

    authAdmin()
    const tooEarly = await getAdminUsage(new Request('https://keytao.rea.ink/api/admin/usage?month=2025-01'))
    expect(tooEarly.status).toBe(400)

    authAdmin()
    const ok = await getAdminUsage(new Request('https://keytao.rea.ink/api/admin/usage?month=2026-12'))
    expect(ok.status).toBe(200)
    const json = await ok.json()
    expect(json.days).toBeNull()
    expect(json.month).toBe('2026-12')
    expect(typeof json.generatedAt).toBe('string')
    expect(json.availableMonths.first).toBe('2026-12')
    expect(Array.isArray(json.monthly)).toBe(true)
  })

  it('computes period bounds for finished months, running months (2nd & 31st), February, and year rollover', () => {
    // Finished month (year rollover: Jan 2027 vs Dec 2026)
    expect(buildUsagePeriod({ month: '2027-01' }, '2027-02-10')).toMatchObject({
      kind: 'month',
      month: '2027-01',
      isRunning: false,
      startKey: '2027-01-01',
      endKey: '2027-01-31',
      prevStartKey: '2026-12-01',
      prevEndKey: '2026-12-31',
      comparisonTarget: '上月',
      label: '1 月',
    })

    // Running month on the 2nd across year boundary
    expect(buildUsagePeriod({ month: '2027-01' }, '2027-01-02')).toMatchObject({
      isRunning: true,
      startKey: '2027-01-01',
      endKey: '2027-01-02',
      prevStartKey: '2026-12-01',
      prevEndKey: '2026-12-02',
      comparisonTarget: '上月同期',
    })

    // Running month on the 31st when previous month is February (non-leap and leap)
    expect(buildUsagePeriod({ month: '2027-03' }, '2027-03-31')).toMatchObject({
      isRunning: true,
      startKey: '2027-03-01',
      endKey: '2027-03-31',
      prevStartKey: '2027-02-01',
      prevEndKey: '2027-02-28',
      comparisonTarget: '上月同期',
    })
    expect(buildUsagePeriod({ month: '2028-03' }, '2028-03-31')).toMatchObject({
      prevStartKey: '2028-02-01',
      prevEndKey: '2028-02-29',
    })

    // Running month on the 31st when previous month has 30 days
    expect(buildUsagePeriod({ month: '2027-05' }, '2027-05-31')).toMatchObject({
      prevStartKey: '2027-04-01',
      prevEndKey: '2027-04-30',
    })
  })

  it('caches admin usage stats per days/month for 55 seconds, shares in-flight work, and bounds cache size', async () => {
    expect(ADMIN_USAGE_CACHE_TTL_MS).toBe(55 * 1000)
    expect(ADMIN_USAGE_CACHE_MAX_ENTRIES).toBe(24)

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
    expect(r1.generatedAt).toBe(t0.toISOString())
    expect(db.user.count).toHaveBeenCalledTimes(1)

    // Within 55 seconds for the same days: served from memory cache
    const tWithin = new Date(t0.getTime() + 40 * 1000)
    const r3 = await getAdminUsageStats({ days: 7, now: tWithin, skipExternalSync: true })
    expect(r3.kpis.totalUsers).toBe(12)
    expect(db.user.count).toHaveBeenCalledTimes(1)

    // Different days value has its own cache slot
    db.user.count.mockResolvedValueOnce(15)
    const r30 = await getAdminUsageStats({ days: 30, now: tWithin, skipExternalSync: true })
    expect(r30.kpis.totalUsers).toBe(15)
    expect(db.user.count).toHaveBeenCalledTimes(2)

    // Month keys have their own cache slots and respect max size <= 8
    db.aiUsageDaily.aggregate.mockResolvedValue({ _min: { dateKey: '2026-01-01' } })
    const months = [
      '2026-04', '2026-05', '2026-06', '2026-07',
      '2026-08', '2026-09', '2026-10', '2026-11', '2026-12',
    ]
    for (const m of months) {
      await getAdminUsageStats({ month: m, now: tWithin, skipExternalSync: true })
    }
    expect(getAdminUsageCacheSizeForTests()).toBeLessThanOrEqual(ADMIN_USAGE_CACHE_MAX_ENTRIES)

    // After 55 seconds from tWithin: all earlier entries expire and drop, leaving only the recomputed entry
    const callsBeforeExpiry = db.user.count.mock.calls.length
    db.user.count.mockResolvedValueOnce(18)
    const tExpired = new Date(tWithin.getTime() + ADMIN_USAGE_CACHE_TTL_MS + 1000)
    const rExpired = await getAdminUsageStats({ days: 7, now: tExpired, skipExternalSync: true })
    expect(rExpired.kpis.totalUsers).toBe(18)
    expect(db.user.count).toHaveBeenCalledTimes(callsBeforeExpiry + 1)
    expect(getAdminUsageCacheSizeForTests()).toBe(1)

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

  it('skips GitHub DB reads on recordPageView when the in-memory hourly timer is fresh', async () => {
    expect(GITHUB_REFRESH_INTERVAL_MS).toBe(60 * 60 * 1000)
    const t0 = new Date('2027-01-02T10:00:00+08:00')
    const okFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            tag_name: 'v4.0.0',
            draft: false,
            assets: [{ name: 'keytao-app-4.0.0-macos-arm64.dmg', size: 10, download_count: 10 }],
          },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )

    expect(await syncGithubReleaseDownloads({ now: t0, fetchImpl: okFetch, bypassCooldown: true })).toBe(true)
    db.dailyMetric.findFirst.mockClear()

    // Page view 10 minutes later checks memory only — zero dailyMetric.findFirst reads
    await recordPageView({
      route: '/install',
      ip: '198.51.100.77',
      userAgent: BROWSER_UA,
      now: new Date(t0.getTime() + 10 * 60 * 1000),
      triggerGithubSync: true,
    })
    expect(db.dailyMetric.findFirst).not.toHaveBeenCalled()
  })

  it('validates platform query param and includes platform in bounded cache keys', async () => {
    const authAdmin = () => {
      getSession.mockResolvedValueOnce({ id: 5 })
      db.user.findUnique.mockResolvedValueOnce({ id: 5, roles: [{ value: 'R:ROOT' }] })
    }

    for (const bad of ['', 'unknown', 'solaris', 'MacOS']) {
      authAdmin()
      const res = await getAdminUsage(
        new Request(`https://keytao.rea.ink/api/admin/usage?days=7&platform=${bad}`),
      )
      expect(res.status).toBe(400)
    }

    authAdmin()
    const okIos = await getAdminUsage(
      new Request('https://keytao.rea.ink/api/admin/usage?days=7&platform=ios'),
    )
    expect(okIos.status).toBe(200)
    const iosJson = await okIos.json()
    expect(iosJson.platform).toBe('ios')

    // Platform is part of the cache key and total cache entries stay bounded <= ADMIN_USAGE_CACHE_MAX_ENTRIES
    resetUsageStatsRuntimeState()
    db.aiUsageDaily.aggregate.mockResolvedValue({ _min: { dateKey: '2026-01-01' } })
    const t0 = new Date('2027-01-02T12:00:00+08:00')
    const platforms = [null, 'macos', 'windows', 'linux', 'android', 'ios'] as const
    const months = ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12']
    for (const p of platforms) {
      for (const m of months) {
        await getAdminUsageStats({ month: m, platform: p, now: t0, skipExternalSync: true })
      }
    }
    expect(getAdminUsageCacheSizeForTests()).toBeLessThanOrEqual(ADMIN_USAGE_CACHE_MAX_ENTRIES)
  })
})
