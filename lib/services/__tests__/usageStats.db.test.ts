import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import {
  ADMIN_USAGE_CACHE_TTL_MS,
  GITHUB_REFRESH_INTERVAL_MS,
  InvalidUsageRangeError,
  finalizePastVisitors,
  getAdminUsageStats,
  recordCdnDownload,
  recordPageView,
  resetUsageStatsRuntimeState,
  syncGithubReleaseDownloads,
} from '../usageStats'

const UA_A = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
const UA_B = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'

async function cleanupUsageTables() {
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      daily_metrics,
      daily_visitors,
      "AiUsageDaily",
      "PaymentOrder",
      "UserSubscription",
      "SubscriptionPlan"
    CASCADE
  `)
  await prisma.$executeRaw`DELETE FROM users WHERE email LIKE 'usage_test_%@example.com'`
}

beforeEach(async () => {
  resetUsageStatsRuntimeState()
  await cleanupUsageTables()
})

afterEach(async () => {
  await cleanupUsageTables()
})

describe('usageStats DB integration', () => {
  it('deduplicates daily visitor marks and rolls past days once even when called twice and in parallel', async () => {
    const day1 = new Date('2027-01-01T10:00:00+08:00')
    const day2 = new Date('2027-01-02T10:00:00+08:00')

    // Same visitor twice + another visitor on day 1
    await recordPageView({ route: '/install', ip: '198.51.100.1', userAgent: UA_A, now: day1, triggerGithubSync: false })
    await recordPageView({ route: '/market', ip: '198.51.100.1', userAgent: UA_A, now: day1, triggerGithubSync: false })
    await recordPageView({ route: '/install', ip: '198.51.100.2', userAgent: UA_B, now: day1, triggerGithubSync: false })

    expect(await prisma.dailyVisitor.count({ where: { dateKey: '2027-01-01' } })).toBe(2)

    // Rollover day 1 in parallel from two concurrent callers + a sequential repeat
    const [r1, r2] = await Promise.all([
      finalizePastVisitors('2027-01-02'),
      finalizePastVisitors('2027-01-02'),
    ])
    const r3 = await finalizePastVisitors('2027-01-02')

    expect(r1 + r2 + r3).toBe(2)
    expect(await prisma.dailyVisitor.count({ where: { dateKey: '2027-01-01' } })).toBe(0)

    const visitorMetric = await prisma.dailyMetric.findUnique({
      where: { dateKey_kind_name: { dateKey: '2027-01-01', kind: 'visitors', name: 'unique' } },
    })
    expect(visitorMetric?.count).toBe(2)

    // First view on day 2 creates a new hash for the same IP+UA and keeps day 1 count intact
    await recordPageView({ route: '/', ip: '198.51.100.1', userAgent: UA_A, now: day2, triggerGithubSync: false })
    expect(await prisma.dailyVisitor.count({ where: { dateKey: '2027-01-02' } })).toBe(1)
    const day1Still = await prisma.dailyMetric.findUnique({
      where: { dateKey_kind_name: { dateKey: '2027-01-01', kind: 'visitors', name: 'unique' } },
    })
    expect(day1Still?.count).toBe(2)
  })

  it('refreshes GitHub downloads after an hour without blocking admin when today has a snapshot, and preserves stored numbers on failure', async () => {
    const day1 = new Date('2027-01-01T12:00:00+08:00')
    const day1Plus30m = new Date(day1.getTime() + 30 * 60 * 1000)
    const day1Plus60m = new Date(day1.getTime() + GITHUB_REFRESH_INTERVAL_MS)
    const day1Plus125m = new Date(day1.getTime() + 2 * GITHUB_REFRESH_INTERVAL_MS + 5 * 60 * 1000)
    const day2 = new Date('2027-01-02T12:00:00+08:00')

    const makeReleasesRes = (macArm: number, macX64: number, linux: number) =>
      new Response(
        JSON.stringify([
          {
            tag_name: 'v4.0.0',
            draft: false,
            assets: [
              { name: 'keytao-app-4.0.0-macos-arm64.dmg', size: 10, download_count: macArm },
              { name: 'keytao-app-4.0.0-macos-x86_64.dmg', size: 10, download_count: macX64 },
              { name: 'keytao-app-4.0.0-linux-x64.deb', size: 10, download_count: linux },
              { name: 'SHA256SUMS', size: 10, download_count: 999 },
            ],
          },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )

    const okFetch = vi
      .fn()
      .mockResolvedValueOnce(makeReleasesRes(15, 5, 30))
      .mockResolvedValueOnce(makeReleasesRes(25, 5, 40))

    expect(await syncGithubReleaseDownloads({ now: day1, fetchImpl: okFetch, bypassCooldown: true })).toBe(true)
    // Before 60 minutes: must NOT re-fetch GitHub
    expect(await syncGithubReleaseDownloads({ now: day1Plus30m, fetchImpl: okFetch, bypassCooldown: true })).toBe(false)
    expect(okFetch).toHaveBeenCalledTimes(1)

    // At 60 minutes: re-fetches and overwrites today's snapshot
    expect(await syncGithubReleaseDownloads({ now: day1Plus60m, fetchImpl: okFetch, bypassCooldown: true })).toBe(true)
    expect(okFetch).toHaveBeenCalledTimes(2)

    const macMetric = await prisma.dailyMetric.findUnique({
      where: { dateKey_kind_name: { dateKey: '2027-01-01', kind: 'github', name: '4.0.0|macos' } },
    })
    const linuxMetric = await prisma.dailyMetric.findUnique({
      where: { dateKey_kind_name: { dateKey: '2027-01-01', kind: 'github', name: '4.0.0|linux' } },
    })
    expect(macMetric?.count).toBe(30)
    expect(linuxMetric?.count).toBe(40)

    // Admin request after another hour when today's snapshot already exists MUST NOT wait for GitHub
    let resolveDeferred!: (res: Response) => void
    const deferredFetch = vi.fn().mockImplementation(
      () => new Promise<Response>(resolve => { resolveDeferred = resolve }),
    )
    const fastStats = await getAdminUsageStats({ days: 7, now: day1Plus125m, fetchImpl: deferredFetch })
    expect(deferredFetch).toHaveBeenCalledTimes(1)
    expect(fastStats.downloads.versions[0]).toMatchObject({ version: '4.0.0', github: 70 })

    // Resolve the background GitHub refresh; once the 55s cache expires, the next admin response sees the new number
    resolveDeferred(makeReleasesRes(35, 5, 50))
    await new Promise(resolve => setTimeout(resolve, 50))
    const nextMinute = new Date(day1Plus125m.getTime() + ADMIN_USAGE_CACHE_TTL_MS + 1000)
    const refreshedStats = await getAdminUsageStats({ days: 7, now: nextMinute, skipExternalSync: true })
    expect(refreshedStats.downloads.versions[0]).toMatchObject({ version: '4.0.0', github: 90 })

    // Next day GitHub fails: previous snapshot must remain intact and be returned with its date
    const failingFetch = vi.fn().mockResolvedValue(new Response('rate limited', { status: 503 }))
    const stats = await getAdminUsageStats({ days: 7, now: day2, fetchImpl: failingFetch })
    expect(stats.downloads.githubSnapshotDateKey).toBe('2027-01-01')
    expect(stats.downloads.versions[0]).toMatchObject({ version: '4.0.0', github: 90 })
  })

  it('computes paid rule, funnel, countingSince, previous-period guard, and leaks no user identifiers', async () => {
    const now = new Date('2027-01-02T15:00:00+08:00')

    // Create 6 users with distinctive names/emails to verify none appear in the output
    const users = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        prisma.user.create({
          data: {
            name: `secret_usage_user_${i}`,
            email: `usage_test_${i}@example.com`,
          },
        }),
      ),
    )

    // User 0: paid subscription (2 PAID orders -> must count as 1 distinct paid user)
    await prisma.paymentOrder.createMany({
      data: [
        {
          orderNo: 'UT_PAID_1',
          userId: users[0].id,
          purpose: 'SUBSCRIPTION',
          channel: 'XORPAY_WECHAT',
          amountFen: 1200,
          status: 'PAID',
          paidAt: now,
        },
        {
          orderNo: 'UT_PAID_2',
          userId: users[0].id,
          purpose: 'SUBSCRIPTION',
          channel: 'XORPAY_ALIPAY',
          amountFen: 9900,
          status: 'PAID',
          paidAt: now,
        },
        // User 1: PAID sponsor order -> MUST NOT count as paid user
        {
          orderNo: 'UT_SPONSOR',
          userId: users[1].id,
          purpose: 'SPONSOR',
          channel: 'XORPAY_WECHAT',
          amountFen: 5000,
          status: 'PAID',
          paidAt: now,
        },
        // User 2: PAID trial order with amountFen = 0 -> MUST NOT count as paid user
        {
          orderNo: 'UT_TRIAL_ZERO',
          userId: users[2].id,
          purpose: 'TRIAL',
          channel: 'TRIAL',
          amountFen: 0,
          status: 'PAID',
          paidAt: now,
        },
        // User 3: PENDING order with amountFen > 0 -> MUST NOT count as paid user
        {
          orderNo: 'UT_PENDING',
          userId: users[3].id,
          purpose: 'SUBSCRIPTION',
          channel: 'MANUAL_QR',
          amountFen: 1200,
          status: 'PENDING',
        },
        // User 4: ADMIN_GRANT with amountFen = 0 -> MUST NOT count as paid user
        {
          orderNo: 'UT_GRANT',
          userId: users[4].id,
          purpose: 'ADMIN_GRANT',
          channel: 'ADMIN_GRANT',
          amountFen: 0,
          status: 'PAID',
          paidAt: now,
        },
      ],
    })

    // Subscriptions: 2 expired trials (users 1 and 2) + 1 active trial (user 3)
    await prisma.userSubscription.createMany({
      data: [
        {
          userId: users[1].id,
          tier: 'trial',
          status: 'EXPIRED',
          source: 'TRIAL',
          trialClaimedAt: new Date('2026-12-25T00:00:00Z'),
          startsAt: new Date('2026-12-25T00:00:00Z'),
          expiresAt: new Date('2026-12-28T00:00:00Z'),
        },
        {
          userId: users[2].id,
          tier: 'trial',
          status: 'TRIAL',
          source: 'TRIAL',
          trialClaimedAt: new Date('2026-12-26T00:00:00Z'),
          startsAt: new Date('2026-12-26T00:00:00Z'),
          expiresAt: new Date('2026-12-29T00:00:00Z'),
        },
        {
          userId: users[3].id,
          tier: 'trial',
          status: 'TRIAL',
          source: 'TRIAL',
          trialClaimedAt: new Date('2027-01-01T00:00:00Z'),
          startsAt: new Date('2027-01-01T00:00:00Z'),
          expiresAt: new Date('2027-01-04T00:00:00Z'),
        },
      ],
    })

    // AiUsageDaily: user 0 used on 12/25 (before 7d range) and 1/1; user 1 used only on 12/25; user 2 used on 1/2
    await prisma.aiUsageDaily.createMany({
      data: [
        { userId: users[0].id, dateKey: '2026-12-25', wordCommits: 100 },
        { userId: users[0].id, dateKey: '2027-01-01', wordCommits: 250 },
        { userId: users[1].id, dateKey: '2026-12-25', wordCommits: 80 },
        { userId: users[2].id, dateKey: '2027-01-02', wordCommits: 300 },
        { userId: users[3].id, dateKey: '2027-01-02', wordCommits: 0 }, // 0 commits does NOT count as in use
      ],
    })

    // Record a CDN download
    await recordCdnDownload({
      key: 'releases/app/v4.0.0/keytao-app-4.0.0-linux-x64.deb',
      client: 'web',
      now,
    })

    const stats7 = await getAdminUsageStats({ days: 7, now, skipExternalSync: true })
    expect(stats7.kpis.paidUsers).toBe(1)
    expect(stats7.kpis.trialUsers).toBe(3)
    expect(stats7.kpis.activeUsers).toBe(2)
    expect(stats7.kpis.cdnDownloads).toBe(1)
    // On 2027-01-02, 7d range starts 2026-12-27 (>= 2026-12-23), so current 7d has no usageCountingSince,
    // while previous 7d (2026-12-20..2026-12-26) started before 2026-12-23 -> prevActiveUsers must be null!
    expect(stats7.kpis.usageCountingSince).toBeNull()
    expect(stats7.kpis.prevActiveUsers).toBeNull()
    expect(stats7.users.funnel.map(f => [f.key, f.count])).toEqual([
      ['registered', 6],
      ['used_once', 3],
      ['used_range', 2],
      ['trial', 3],
      ['paid', 1],
    ])

    // For 30d range (starts 2026-12-04 < 2026-12-23), usageCountingSince must be '2026-12-23'
    const stats30 = await getAdminUsageStats({ days: 30, now, skipExternalSync: true })
    expect(stats30.kpis.usageCountingSince).toBe('2026-12-23')
    expect(stats30.kpis.activeUsers).toBe(3)
    expect(stats30.kpis.prevActiveUsers).toBeNull()

    // On 2027-01-10, both current 7d (1/4..1/10) and prev 7d (12/28..1/3) are >= 2026-12-23 -> prevActiveUsers is populated!
    const later = new Date('2027-01-10T15:00:00+08:00')
    const statsLater = await getAdminUsageStats({ days: 7, now: later, skipExternalSync: true })
    expect(statsLater.kpis.prevActiveUsers).toBe(2)

    // Privacy check: no user names or emails leak into JSON
    const serialized = JSON.stringify(stats7)
    expect(serialized).not.toContain('secret_usage_user_')
    expect(serialized).not.toContain('usage_test_')
  })

  it('caps daily_visitors rows per day while still counting page views, and never inserts visitor rows for already-finalized days', async () => {
    const day1 = new Date('2027-01-01T23:59:59+08:00')

    // Hard cap of 2 visitors: 4 distinct visitors produce 4 page views but only 2 visitor rows
    for (let i = 0; i < 4; i++) {
      await recordPageView({
        route: '/install',
        ip: `198.51.100.${20 + i}`,
        userAgent: `${UA_A} ${i}`,
        now: day1,
        triggerGithubSync: false,
        maxDailyVisitors: 2,
      })
    }
    expect(await prisma.dailyVisitor.count({ where: { dateKey: '2027-01-01' } })).toBe(2)
    const pageMetric = await prisma.dailyMetric.findUnique({
      where: { dateKey_kind_name: { dateKey: '2027-01-01', kind: 'page', name: '/install' } },
    })
    expect(pageMetric?.count).toBe(4)

    // Finalize day 1, then simulate another worker (reset runtime state) receiving a late day-1 view
    await finalizePastVisitors('2027-01-02')
    resetUsageStatsRuntimeState()

    await recordPageView({
      route: '/install',
      ip: '198.51.100.99',
      userAgent: UA_B,
      now: day1,
      triggerGithubSync: false,
    })

    // Must not re-insert into daily_visitors or bump finalized visitor count on next rollover
    expect(await prisma.dailyVisitor.count({ where: { dateKey: '2027-01-01' } })).toBe(0)
    await finalizePastVisitors('2027-01-02')
    const finalizedVisitors = await prisma.dailyMetric.findUnique({
      where: { dateKey_kind_name: { dateKey: '2027-01-01', kind: 'visitors', name: 'unique' } },
    })
    expect(finalizedVisitors?.count).toBe(2)
  })

  it('returns null githubDownloadsDelta on first snapshot without hiding earlier CDN days', async () => {
    const day1 = new Date('2027-01-01T12:00:00+08:00')
    const day2 = new Date('2027-01-02T12:00:00+08:00')

    await prisma.dailyMetric.createMany({
      data: [
        { dateKey: '2027-01-01', kind: 'download', name: '4.0.0|macos|web', count: 10 },
        { dateKey: '2027-01-02', kind: 'download', name: '4.0.0|macos|web', count: 5 },
        { dateKey: '2027-01-02', kind: 'github', name: '4.0.0|macos', count: 500 },
      ],
    })

    const stats = await getAdminUsageStats({ days: 7, now: day2, skipExternalSync: true })
    expect(stats.kpis.githubDownloadsDelta).toBeNull()
    expect(stats.kpis.cdnDownloads).toBe(15)
    expect(stats.kpis.downloadsTotal).toBe(15)
    expect(stats.kpis.downloadsCountingSince).toBe('2027-01-01')

    // And day1 still reflects CDN start date
    expect(day1.getTime()).toBeLessThan(day2.getTime())
  })

  it('counts only trial-paid users in ended_unpaid_trials and suppresses install_conversion when counting windows differ', async () => {
    const now = new Date('2027-01-02T15:00:00+08:00')
    const users = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        prisma.user.create({
          data: {
            name: `trial_finding_user_${i}`,
            email: `usage_test_tf_${i}@example.com`,
          },
        }),
      ),
    )

    // 3 expired unpaid trials (users 0..2)
    await prisma.userSubscription.createMany({
      data: users.slice(0, 3).map(u => ({
        userId: u.id,
        tier: 'trial' as const,
        status: 'EXPIRED' as const,
        source: 'TRIAL' as const,
        trialClaimedAt: new Date('2026-12-25T00:00:00Z'),
        startsAt: new Date('2026-12-25T00:00:00Z'),
        expiresAt: new Date('2026-12-28T00:00:00Z'),
      })),
    })

    // 2 direct-paid users (users 3..4) who NEVER had a trial
    await prisma.paymentOrder.createMany({
      data: users.slice(3, 5).map((u, idx) => ({
        orderNo: `UT_DIRECT_PAID_${idx}`,
        userId: u.id,
        purpose: 'SUBSCRIPTION',
        channel: 'XORPAY_WECHAT' as const,
        amountFen: 1200,
        status: 'PAID' as const,
        paidAt: now,
      })),
    })

    // Page views start 2026-12-30 while CDN downloads start 2027-01-01 (mismatched windows)
    await prisma.dailyMetric.createMany({
      data: [
        { dateKey: '2026-12-30', kind: 'page', name: '/install', count: 100 },
        { dateKey: '2027-01-01', kind: 'download', name: '4.0.0|macos|web', count: 20 },
      ],
    })

    const stats = await getAdminUsageStats({ days: 7, now, skipExternalSync: true })
    expect(stats.kpis.paidUsers).toBe(2)

    const trialFinding = stats.findings.find(f => f.id === 'ended_unpaid_trials')
    expect(trialFinding).toMatchObject({
      headline: '试用没有转成付费。',
      detail: '3 人试用过 AI，都已到期，没有人付款。',
    })

    const convFinding = stats.findings.find(f => f.id === 'install_conversion')
    expect(convFinding).toBeUndefined()
  })

  it('computes month-by-month stats, GitHub multi-month deltas, monthly bars matching cards, and running-month same-day comparisons', async () => {
    const now = new Date('2027-01-02T21:58:00+08:00')
    const users = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        prisma.user.create({
          data: {
            name: `monthly_user_${i}`,
            email: `usage_test_m_${i}@example.com`,
          },
        }),
      ),
    )

    // Seed 4 months:
    // - Page views start in 2026-10
    // - CDN & GitHub downloads start in 2026-11
    // - AiUsageDaily starts in 2026-11 (earlier than WORD_COMMITS_START_DATE to verify dynamic start & no-bar before start)
    await prisma.aiUsageDaily.createMany({
      data: [
        // 2026-11: 5 distinct users
        ...users.slice(0, 5).map(u => ({ userId: u.id, dateKey: '2026-11-15', wordCommits: 1000 })),
        // 2026-12: 6 users on 12-01..12-02 (same-day comparison window for Jan 2) + 2 more later in Dec = 8 distinct users
        ...users.slice(0, 6).map(u => ({ userId: u.id, dateKey: '2026-12-01', wordCommits: 800 })),
        { userId: users[6].id, dateKey: '2026-12-15', wordCommits: 1200 },
        { userId: users[7].id, dateKey: '2026-12-20', wordCommits: 900 },
        // 2027-01 (running month, up to Jan 2): 3 distinct users
        { userId: users[0].id, dateKey: '2027-01-01', wordCommits: 600 },
        { userId: users[1].id, dateKey: '2027-01-01', wordCommits: 400 },
        { userId: users[2].id, dateKey: '2027-01-02', wordCommits: 500 },
      ],
    })

    await prisma.dailyMetric.createMany({
      data: [
        // Page views across 4 months (Oct..Jan)
        { dateKey: '2026-10-10', kind: 'page', name: '/install', count: 80 },
        { dateKey: '2026-11-05', kind: 'page', name: '/install', count: 120 },
        { dateKey: '2026-12-01', kind: 'page', name: '/install', count: 60 },
        { dateKey: '2026-12-20', kind: 'page', name: '/market', count: 140 },
        { dateKey: '2027-01-01', kind: 'page', name: '/install', count: 40 },
        { dateKey: '2027-01-02', kind: 'page', name: '/', count: 35 },

        // Visitors
        { dateKey: '2026-10-10', kind: 'visitors', name: 'unique', count: 20 },
        { dateKey: '2026-11-05', kind: 'visitors', name: 'unique', count: 30 },
        { dateKey: '2026-12-01', kind: 'visitors', name: 'unique', count: 15 },
        { dateKey: '2027-01-01', kind: 'visitors', name: 'unique', count: 10 },

        // CDN downloads start in 2026-11 (no downloads in 2026-10)
        { dateKey: '2026-11-10', kind: 'download', name: '4.0.0|macos|web', count: 10 },
        { dateKey: '2026-12-01', kind: 'download', name: '4.0.0|macos|web', count: 7 },
        { dateKey: '2026-12-01', kind: 'download', name: '4.0.0|macos|app', count: 3 },
        { dateKey: '2026-12-18', kind: 'download', name: '4.0.0|linux|web', count: 15 },
        { dateKey: '2027-01-01', kind: 'download', name: '4.0.0|macos|web', count: 5 },
        { dateKey: '2027-01-02', kind: 'download', name: '4.0.0|windows|app', count: 4 },

        // GitHub snapshots across 3 months (Nov, Dec, Jan)
        { dateKey: '2026-11-10', kind: 'github', name: '4.0.0|macos', count: 100 },
        { dateKey: '2026-11-28', kind: 'github', name: '4.0.0|macos', count: 130 },
        { dateKey: '2026-12-02', kind: 'github', name: '4.0.0|macos', count: 145 },
        { dateKey: '2026-12-30', kind: 'github', name: '4.0.0|macos', count: 200 },
        { dateKey: '2026-12-30', kind: 'github', name: '4.0.0|linux', count: 50 },
        { dateKey: '2027-01-02', kind: 'github', name: '4.0.0|macos', count: 215 },
        { dateKey: '2027-01-02', kind: 'github', name: '4.0.0|linux', count: 60 },
      ],
    })

    // Add 4 live visitors for today (2027-01-02)
    await prisma.dailyVisitor.createMany({
      data: [
        { dateKey: '2027-01-02', hash: 'h1' },
        { dateKey: '2027-01-02', hash: 'h2' },
        { dateKey: '2027-01-02', hash: 'h3' },
        { dateKey: '2027-01-02', hash: 'h4' },
      ],
    })

    // 1. Out-of-bounds months reject with InvalidUsageRangeError
    await expect(
      getAdminUsageStats({ month: '2026-09', now, skipExternalSync: true }),
    ).rejects.toBeInstanceOf(InvalidUsageRangeError)
    await expect(
      getAdminUsageStats({ month: '2027-02', now, skipExternalSync: true }),
    ).rejects.toBeInstanceOf(InvalidUsageRangeError)

    // 2. Finished month: 2026-12
    const dec = await getAdminUsageStats({ month: '2026-12', now, skipExternalSync: true })
    expect(dec.days).toBeNull()
    expect(dec.month).toBe('2026-12')
    expect(dec.rangeStartKey).toBe('2026-12-01')
    expect(dec.rangeEndKey).toBe('2026-12-31')
    expect(dec.comparisonTarget).toBe('上月')
    expect(dec.availableMonths).toEqual({ first: '2026-10', last: '2027-01' })
    expect(dec.kpis.activeUsers).toBe(8)
    // Usage started on 2026-11-15 (> 2026-11-01), so Nov wasn't fully recorded -> prevActiveUsers is null
    expect(dec.kpis.prevActiveUsers).toBeNull()
    // GitHub delta for Dec: snapshot(2026-12-30: macos=200, linux=50) - snapshot(2026-11-28: macos=130) = 70 + 50 = 120
    expect(dec.kpis.githubDownloadsDelta).toBe(120)
    expect(dec.kpis.cdnDownloads).toBe(25)
    expect(dec.kpis.downloadsTotal).toBe(145)
    // Platforms & versions use Dec's end snapshot (2026-12-30), NOT Jan's snapshot
    expect(dec.downloads.githubSnapshotDateKey).toBe('2026-12-30')
    expect(dec.downloads.versions[0]).toMatchObject({ version: '4.0.0', github: 250, cdn: 25, cdnWeb: 22, cdnApp: 3 })
    expect(dec.downloads.dailyCdnDownloads.find(d => d.dateKey === '2026-12-01')).toMatchObject({
      total: 10,
      web: 7,
      app: 3,
    })
    // Funnel & active days buckets for month
    expect(dec.users.funnel.find(f => f.key === 'used_range')?.label).toBe('12 月在用')
    expect(dec.users.activeDaysBuckets.at(-1)?.label).toBe('22–31 天')
    // Past month does NOT include today's live visitors
    expect(dec.views.dailyViews.some(d => d.dateKey === '2027-01-02')).toBe(false)

    // 3. Running month on the 2nd (2027-01): compares against 2026-12-01..2026-12-02 (上月同期)
    const jan = await getAdminUsageStats({ month: '2027-01', now, skipExternalSync: true })
    expect(jan.rangeStartKey).toBe('2027-01-01')
    expect(jan.rangeEndKey).toBe('2027-01-02')
    expect(jan.comparisonTarget).toBe('上月同期')
    expect(jan.kpis.activeUsers).toBe(3)
    // Only the 6 users active on Dec 1..2 count for prevActiveUsers (not users 6 & 7 from Dec 15/20!)
    expect(jan.kpis.prevActiveUsers).toBe(6)
    // Page views: Jan 1..2 = 75 vs Dec 1..2 = 60 (not Dec 20!)
    expect(jan.kpis.pageViews).toBe(75)
    expect(jan.kpis.prevPageViews).toBe(60)
    // GitHub delta for Jan: (215-200) + (60-50) = 25; CDN = 9 -> total = 34
    expect(jan.kpis.githubDownloadsDelta).toBe(25)
    expect(jan.kpis.cdnDownloads).toBe(9)
    expect(jan.kpis.downloadsTotal).toBe(34)
    // Prev downloads for Dec 1..2: CDN(10) + GitHub(145-130 = 15) = 25
    expect(jan.kpis.prevDownloadsTotal).toBe(25)
    // Running month includes today's live visitors (Jan 1: 10, Jan 2: 4 -> avg 7)
    expect(jan.kpis.avgDailyVisitors).toBe(7)
    expect(jan.findings.find(f => f.id === 'active_users_delta')?.headline).toContain('上月同期')

    // 4. Every monthly bar equals the KPI card of that month, and months before a counter began are null
    expect(jan.monthly).toHaveLength(4)
    const oct = await getAdminUsageStats({ month: '2026-10', now, skipExternalSync: true })
    const nov = await getAdminUsageStats({ month: '2026-11', now, skipExternalSync: true })

    const byMonth = new Map(jan.monthly!.map(m => [m.month, m]))
    // 2026-10: before usage and downloads began -> null bars; pageViews = 80
    expect(byMonth.get('2026-10')).toMatchObject({
      activeUsers: null,
      wordCommits: null,
      downloads: null,
      pageViews: oct.kpis.pageViews,
    })
    // 2026-11, 2026-12, 2027-01: bars strictly match each month's card
    for (const [mKey, res] of [
      ['2026-11', nov],
      ['2026-12', dec],
      ['2027-01', jan],
    ] as const) {
      const bar = byMonth.get(mKey)!
      const wordsSum = res.users.dailyWords.reduce((sum, d) => sum + d.count, 0)
      expect(bar.activeUsers).toBe(res.kpis.activeUsers)
      expect(bar.wordCommits).toBe(wordsSum)
      expect(bar.downloads).toBe(res.kpis.downloadsTotal)
      expect(bar.pageViews).toBe(res.kpis.pageViews)
    }

    // 5. Running month on the 31st of March caps previous comparison at Feb 28
    const mar31 = new Date('2027-03-31T15:00:00+08:00')
    await prisma.dailyMetric.createMany({
      data: [
        { dateKey: '2027-02-28', kind: 'page', name: '/', count: 50 },
        { dateKey: '2027-03-01', kind: 'page', name: '/', count: 70 },
        { dateKey: '2027-03-31', kind: 'page', name: '/', count: 30 },
      ],
    })
    const mar = await getAdminUsageStats({ month: '2027-03', now: mar31, skipExternalSync: true })
    expect(mar.comparisonTarget).toBe('上月同期')
    expect(mar.kpis.pageViews).toBe(100)
    expect(mar.kpis.prevPageViews).toBe(50)
  })
})
