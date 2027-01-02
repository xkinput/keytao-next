import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import {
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

  it('stores GitHub cumulative download counts once per day and preserves last stored numbers on failure', async () => {
    const day1 = new Date('2027-01-01T12:00:00+08:00')
    const day2 = new Date('2027-01-02T12:00:00+08:00')

    const okFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            tag_name: 'v4.0.0',
            draft: false,
            assets: [
              { name: 'keytao-app-4.0.0-macos-arm64.dmg', size: 10, download_count: 15 },
              { name: 'keytao-app-4.0.0-macos-x86_64.dmg', size: 10, download_count: 5 },
              { name: 'keytao-app-4.0.0-linux-x64.deb', size: 10, download_count: 30 },
              { name: 'SHA256SUMS', size: 10, download_count: 999 },
            ],
          },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )

    expect(await syncGithubReleaseDownloads({ now: day1, fetchImpl: okFetch, bypassCooldown: true })).toBe(true)
    // Second call on the same day must not re-fetch GitHub
    expect(await syncGithubReleaseDownloads({ now: day1, fetchImpl: okFetch, bypassCooldown: true })).toBe(false)
    expect(okFetch).toHaveBeenCalledTimes(1)

    const macMetric = await prisma.dailyMetric.findUnique({
      where: { dateKey_kind_name: { dateKey: '2027-01-01', kind: 'github', name: '4.0.0|macos' } },
    })
    const linuxMetric = await prisma.dailyMetric.findUnique({
      where: { dateKey_kind_name: { dateKey: '2027-01-01', kind: 'github', name: '4.0.0|linux' } },
    })
    expect(macMetric?.count).toBe(20)
    expect(linuxMetric?.count).toBe(30)

    // Next day GitHub fails: previous snapshot must remain intact and be returned with its date
    const failingFetch = vi.fn().mockResolvedValue(new Response('rate limited', { status: 503 }))
    const stats = await getAdminUsageStats({ days: 7, now: day2, fetchImpl: failingFetch })
    expect(stats.downloads.githubSnapshotDateKey).toBe('2027-01-01')
    expect(stats.downloads.versions[0]).toMatchObject({ version: '4.0.0', github: 50 })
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
})
