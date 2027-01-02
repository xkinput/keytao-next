import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '@/lib/prisma'
import {
  emptyMetricsDelta,
  recordAiMetricsDelta,
} from '../aiAdoptionMetrics'
import {
  getAdminUsageStats,
  resetUsageStatsRuntimeState,
} from '../usageStats'

async function cleanupTables() {
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      daily_metrics,
      daily_visitors,
      ai_usage_client_daily,
      "AiUsageDaily",
      "PaymentOrder",
      "UserSubscription",
      "SubscriptionPlan"
    CASCADE
  `)
  await prisma.$executeRaw`DELETE FROM users WHERE email LIKE 'usage_plat_%@example.com'`
}

beforeEach(async () => {
  resetUsageStatsRuntimeState()
  await cleanupTables()
})

afterEach(async () => {
  await cleanupTables()
})

describe('usageStats platform DB integration', () => {
  it('writes both AiUsageDaily and AiUsageClientDaily atomically, rolls back both on failure, and cascades on user delete', async () => {
    const user = await prisma.user.create({
      data: { name: 'plat_tx_user', email: 'usage_plat_tx@example.com' },
    })
    const day = new Date('2027-01-02T10:00:00+08:00')

    await recordAiMetricsDelta(
      user.id,
      { ...emptyMetricsDelta(), wordCommits: 120, aiShownCount: 10, aiAcceptedCount: 4 },
      { now: day, platform: 'macos', version: '4.0.1' },
    )
    // Unknown platform and nonsense version normalize cleanly without refusing
    await recordAiMetricsDelta(
      user.id,
      { ...emptyMetricsDelta(), wordCommits: 30, aiShownCount: 5, aiAcceptedCount: 1 },
      { now: day, platform: 'bad' as unknown as 'unknown', version: 'not-a-version!' },
    )

    const daily = await prisma.aiUsageDaily.findUnique({
      where: { userId_dateKey: { userId: user.id, dateKey: '2027-01-02' } },
    })
    expect(daily).toMatchObject({ wordCommits: 150, aiShownCount: 15, aiAcceptedCount: 5 })

    const clientRows = await prisma.aiUsageClientDaily.findMany({
      where: { userId: user.id },
      orderBy: { platform: 'asc' },
    })
    expect(clientRows).toEqual([
      {
        userId: user.id,
        dateKey: '2027-01-02',
        platform: 'macos',
        version: '4.0.1',
        wordCommits: 120,
        aiShownCount: 10,
        aiAcceptedCount: 4,
      },
      {
        userId: user.id,
        dateKey: '2027-01-02',
        platform: 'unknown',
        version: '',
        wordCommits: 30,
        aiShownCount: 5,
        aiAcceptedCount: 1,
      },
    ])

    // Force second write in transaction to fail: neither table may change
    await prisma.$executeRawUnsafe(`
      ALTER TABLE "ai_usage_client_daily"
      ADD CONSTRAINT "test_block_ios" CHECK ("platform" <> 'ios')
    `)
    try {
      await expect(
        recordAiMetricsDelta(
          user.id,
          { ...emptyMetricsDelta(), wordCommits: 500, aiShownCount: 50, aiAcceptedCount: 25 },
          { now: day, platform: 'ios', version: '4.0.1' },
        ),
      ).rejects.toThrow()
    } finally {
      await prisma.$executeRawUnsafe(`
        ALTER TABLE "ai_usage_client_daily"
        DROP CONSTRAINT IF EXISTS "test_block_ios"
      `)
    }

    const dailyAfterFail = await prisma.aiUsageDaily.findUnique({
      where: { userId_dateKey: { userId: user.id, dateKey: '2027-01-02' } },
    })
    expect(dailyAfterFail?.wordCommits).toBe(150)
    expect(
      await prisma.aiUsageClientDaily.count({ where: { userId: user.id, platform: 'ios' } }),
    ).toBe(0)

    // Deleting the user cascades and deletes all ai_usage_client_daily rows
    await prisma.user.delete({ where: { id: user.id } })
    expect(await prisma.aiUsageClientDaily.count({ where: { userId: user.id } })).toBe(0)
  })

  it('deduplicates multi-platform users without a filter, deduplicates multi-version users on one day, and computes platform/version tables and cross-device finding', async () => {
    const now = new Date('2027-01-02T15:00:00+08:00')
    const users = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        prisma.user.create({
          data: {
            name: `plat_user_${i}`,
            email: `usage_plat_multi_${i}@example.com`,
          },
        }),
      ),
    )

    // User 0 uses macOS (two versions on same day!) AND iPhone on the same day -> 1 user overall, 1 on macOS, 1 on iPhone
    await recordAiMetricsDelta(
      users[0].id,
      { ...emptyMetricsDelta(), wordCommits: 300, aiShownCount: 15, aiAcceptedCount: 6 },
      { now, platform: 'macos', version: '4.0.0' },
    )
    await recordAiMetricsDelta(
      users[0].id,
      { ...emptyMetricsDelta(), wordCommits: 200, aiShownCount: 10, aiAcceptedCount: 4 },
      { now, platform: 'macos', version: '4.0.1' },
    )
    await recordAiMetricsDelta(
      users[0].id,
      { ...emptyMetricsDelta(), wordCommits: 100, aiShownCount: 10, aiAcceptedCount: 1 },
      { now, platform: 'ios', version: '4.0.1' },
    )

    // Users 1..3 also use both a computer (windows) and a phone (android) -> total 4 cross-device users out of 10 known-platform users
    for (const u of users.slice(1, 4)) {
      await recordAiMetricsDelta(
        u.id,
        { ...emptyMetricsDelta(), wordCommits: 400, aiShownCount: 10, aiAcceptedCount: 3 },
        { now, platform: 'windows', version: '4.0.1' },
      )
      await recordAiMetricsDelta(
        u.id,
        { ...emptyMetricsDelta(), wordCommits: 150, aiShownCount: 4, aiAcceptedCount: 1 },
        { now, platform: 'android', version: '4.0.0' },
      )
    }

    // Users 4..9 use desktop only (macos) on older versions -> triggers outdated_versions (> 4.0.1? wait: latest stable 4.0.1)
    const oldVersions = ['3.1.0', '3.2.0', '3.3.0', '3.4.0', '3.5.0', '3.6.0']
    for (let i = 0; i < 6; i++) {
      await recordAiMetricsDelta(
        users[4 + i].id,
        { ...emptyMetricsDelta(), wordCommits: 250, aiShownCount: 5, aiAcceptedCount: 2 },
        { now, platform: 'macos', version: oldVersions[i] },
      )
    }
    // User 4 also used 3.0.0 on the same day so we have 9 distinct versions total -> 7 newest + 更早 (deduplicated!)
    await recordAiMetricsDelta(
      users[4].id,
      { ...emptyMetricsDelta(), wordCommits: 50 },
      { now, platform: 'macos', version: '3.0.0' },
    )

    // Users 10..11 are old released Apps without platform header (platform='unknown', version='3.9.0')
    for (const u of users.slice(10, 12)) {
      await recordAiMetricsDelta(
        u.id,
        { ...emptyMetricsDelta(), wordCommits: 180, aiShownCount: 6, aiAcceptedCount: 2 },
        { now, platform: 'unknown', version: '3.9.0' },
      )
    }

    // Paid users: user 0 (macos + ios), user 1 (windows + android), user 10 (unknown)
    await prisma.paymentOrder.createMany({
      data: [users[0], users[1], users[10]].map((u, idx) => ({
        orderNo: `PLAT_PAID_${idx}`,
        userId: u.id,
        purpose: 'SUBSCRIPTION',
        channel: 'XORPAY_WECHAT' as const,
        amountFen: 1200,
        status: 'PAID' as const,
        paidAt: now,
      })),
    })

    // 1. Unfiltered view
    const all = await getAdminUsageStats({ days: 7, now, skipExternalSync: true })
    expect(all.platform).toBeNull()
    expect(all.kpis.activeUsers).toBe(12)
    expect(all.kpis.paidUsers).toBe(3)

    // byPlatform: sorted by activeUsers DESC, unknown last as 旧版本
    expect(all.users.byPlatform.map(r => [r.platform, r.label, r.activeUsers])).toEqual([
      ['macos', 'macOS', 7],
      ['windows', 'Windows', 3],
      ['android', 'Android', 3],
      ['ios', 'iPhone', 1],
      ['unknown', '旧版本', 2],
    ])
    // macOS: user 0 had 2 versions on same day = 1 person-day; total 7 person-days; words = 500 + 6*250 + 50 = 2050 -> round(2050/7)=293
    const macRow = all.users.byPlatform.find(r => r.platform === 'macos')!
    expect(macRow.personDays).toBe(7)
    expect(macRow.wordCommits).toBe(2050)
    expect(macRow.wordsPerPersonDay).toBe(Math.round(2050 / 7))
    // macOS aiShownCount = 25 + 6*5 = 55 >= 20 -> aiAdoptionPct computed; android aiShownCount = 12 < 20 -> null
    expect(macRow.aiAdoptionPct).toBe(Math.round((22 / 55) * 100))
    expect(all.users.byPlatform.find(r => r.platform === 'android')?.aiAdoptionPct).toBeNull()

    // byVersion: 10 versions total -> 7 newest + 更早 = 8 bars; user 4 used both 3.1.0 and 3.0.0 so 更早 has 2 distinct users (users[4] and users[5])
    expect(all.users.byVersion).toHaveLength(8)
    expect(all.users.byVersion[0]).toEqual({ version: '4.0.1', label: '4.0.1', activeUsers: 4 })
    expect(all.users.byVersion[7]).toEqual({ version: '__older__', label: '更早', activeUsers: 2 })

    // Cross-device finding: 10 known-platform users, 4 use both phone and computer
    const crossFinding = all.findings.find(f => f.id === 'cross_device')
    expect(crossFinding).toMatchObject({
      detail: '10 个人里有 4 个手机和电脑都在用。',
    })

    // 2. Filtered view: macos
    const mac = await getAdminUsageStats({ days: 7, platform: 'macos', now, skipExternalSync: true })
    expect(mac.platform).toBe('macos')
    expect(mac.kpis.hasUsageData).toBe(true)
    expect(mac.kpis.activeUsers).toBe(7)
    // User 0 had 2 versions on 2027-01-02 -> dailyActive counts them ONCE (7, not 8) and activeDaysBuckets counts 1 day
    expect(mac.users.dailyActive).toEqual([{ dateKey: '2027-01-02', label: '1/2', count: 7 }])
    expect(mac.users.activeDaysBuckets[0]).toEqual({ label: '1 天', count: 7 })
    // Only user 0 paid among macOS users -> 1 / 7 = 14%
    expect(mac.kpis.paidUsers).toBe(1)
    expect(mac.kpis.paidSharePct).toBe(Math.round((1 / 7) * 100))
    // Filtered hides funnel, byPlatform, byVersion, githubByPlatform, views
    expect(mac.users.funnel).toEqual([])
    expect(mac.users.byPlatform).toEqual([])
    expect(mac.users.byVersion).toEqual([])
    expect(mac.downloads.githubByPlatform).toEqual([])
    expect(mac.views.dailyViews).toEqual([])

    // 3. Empty platform: linux (no usage or download rows)
    const linux = await getAdminUsageStats({ days: 7, platform: 'linux', now, skipExternalSync: true })
    expect(linux.kpis.hasUsageData).toBe(false)
    expect(linux.kpis.hasDownloadsData).toBe(false)
    expect(linux.kpis.activeUsers).toBe(0)
    expect(linux.kpis.paidSharePct).toBeNull()
    expect(linux.users.dailyActive).toEqual([])
    expect(linux.findings).toEqual([])
  })

  it('enforces per-platform counting start, previous-period comparison guard, and month + platform filtering', async () => {
    const now = new Date('2027-01-02T15:00:00+08:00')
    const users = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        prisma.user.create({
          data: { name: `plat_m_user_${i}`, email: `usage_plat_m_${i}@example.com` },
        }),
      ),
    )

    // macOS started 2026-12-01 (covers all of Dec & Jan -> full prev comparison for Jan vs Dec 1..2!)
    // Windows started 2026-12-24 (10 days before 2027-01-02 -> 7d has no prev comparison, 30d shows 从 12 月 24 日起统计, Jan has no prev comparison!)
    await prisma.aiUsageClientDaily.createMany({
      data: [
        // macOS in Dec 1..2 (3 users) + Dec 15 (2 more) + Jan 1..2 (5 users)
        ...users.slice(0, 3).map(u => ({
          userId: u.id, dateKey: '2026-12-01', platform: 'macos', version: '4.0.0', wordCommits: 500,
        })),
        ...users.slice(3, 5).map(u => ({
          userId: u.id, dateKey: '2026-12-15', platform: 'macos', version: '4.0.0', wordCommits: 400,
        })),
        ...users.slice(0, 5).map(u => ({
          userId: u.id, dateKey: '2027-01-01', platform: 'macos', version: '4.0.0', wordCommits: 600,
        })),
        // Windows starts 2026-12-24 (2 users on 12/24, 4 users on 12/29, 3 users on 1/2)
        ...users.slice(0, 2).map(u => ({
          userId: u.id, dateKey: '2026-12-24', platform: 'windows', version: '4.0.0', wordCommits: 300,
        })),
        ...users.slice(0, 4).map(u => ({
          userId: u.id, dateKey: '2026-12-29', platform: 'windows', version: '4.0.0', wordCommits: 350,
        })),
        ...users.slice(0, 3).map(u => ({
          userId: u.id, dateKey: '2027-01-02', platform: 'windows', version: '4.0.0', wordCommits: 450,
        })),
      ],
    })

    // Downloads for macOS and Windows across Dec and Jan
    await prisma.dailyMetric.createMany({
      data: [
        { dateKey: '2026-12-01', kind: 'download', name: '4.0.0|macos|web', count: 10 },
        { dateKey: '2026-12-25', kind: 'download', name: '4.0.0|windows|web', count: 8 },
        { dateKey: '2027-01-01', kind: 'download', name: '4.0.0|macos|app', count: 6 },
        { dateKey: '2027-01-02', kind: 'download', name: '4.0.0|windows|web', count: 5 },
        { dateKey: '2026-12-30', kind: 'github', name: '4.0.0|macos', count: 100 },
        { dateKey: '2026-12-30', kind: 'github', name: '4.0.0|windows', count: 40 },
        { dateKey: '2027-01-02', kind: 'github', name: '4.0.0|macos', count: 120 },
        { dateKey: '2027-01-02', kind: 'github', name: '4.0.0|windows', count: 55 },
      ],
    })

    // Windows 7d (12/27..1/2): fully recorded since 12/24 -> usageCountingSince null, but prev 7d (12/20..12/26) incomplete -> prevActiveUsers null
    const win7 = await getAdminUsageStats({ days: 7, platform: 'windows', now, skipExternalSync: true })
    expect(win7.kpis.usageCountingSince).toBeNull()
    expect(win7.kpis.prevActiveUsers).toBeNull()
    expect(win7.kpis.activeUsers).toBe(4)

    // Windows 30d (12/4..1/2): starts before 12/24 -> usageCountingSince = '2026-12-24'
    const win30 = await getAdminUsageStats({ days: 30, platform: 'windows', now, skipExternalSync: true })
    expect(win30.kpis.usageCountingSince).toBe('2026-12-24')
    expect(win30.users.dailyActive[0]?.dateKey).toBe('2026-12-24')
    expect(win30.kpis.prevActiveUsers).toBeNull()

    // Windows + month=2026-12: partial month starting 2026-12-24, only Windows downloads (CDN 8, GitHub first snapshot -> null delta, version github=40)
    const winDec = await getAdminUsageStats({ month: '2026-12', platform: 'windows', now, skipExternalSync: true })
    expect(winDec.month).toBe('2026-12')
    expect(winDec.platform).toBe('windows')
    expect(winDec.kpis.usageCountingSince).toBe('2026-12-24')
    expect(winDec.kpis.activeUsers).toBe(4)
    expect(winDec.kpis.cdnDownloads).toBe(8)
    expect(winDec.kpis.githubDownloadsDelta).toBeNull()
    expect(winDec.downloads.versions[0]).toMatchObject({ version: '4.0.0', github: 40, cdn: 8 })
    expect(winDec.monthly?.every(m => m.pageViews === null)).toBe(true)

    // macOS + month=2027-01: full prev same-day comparison against Dec 1..2 (3 users -> 5 users), downloads only macOS (CDN 6 + GitHub 120-100 = 26)
    const macJan = await getAdminUsageStats({ month: '2027-01', platform: 'macos', now, skipExternalSync: true })
    expect(macJan.comparisonTarget).toBe('上月同期')
    expect(macJan.kpis.activeUsers).toBe(5)
    expect(macJan.kpis.prevActiveUsers).toBe(3)
    expect(macJan.kpis.cdnDownloads).toBe(6)
    expect(macJan.kpis.githubDownloadsDelta).toBe(20)
    expect(macJan.kpis.downloadsTotal).toBe(26)
    expect(macJan.downloads.versions[0]).toMatchObject({ version: '4.0.0', github: 120, cdn: 6 })

    // Windows + month=2027-01: Dec 1..2 was before 12/24 -> prevActiveUsers MUST be null
    const winJan = await getAdminUsageStats({ month: '2027-01', platform: 'windows', now, skipExternalSync: true })
    expect(winJan.kpis.activeUsers).toBe(3)
    expect(winJan.kpis.prevActiveUsers).toBeNull()
    expect(winJan.kpis.cdnDownloads).toBe(5)
    expect(winJan.kpis.githubDownloadsDelta).toBe(15)
    expect(winJan.kpis.downloadsTotal).toBe(20)
  })
})
