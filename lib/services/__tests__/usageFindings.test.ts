import { describe, expect, it } from 'vitest'
import { buildUsageFindings, type UsageFindingsInput } from '../usageFindings'

function baseInput(overrides: Partial<UsageFindingsInput> = {}): UsageFindingsInput {
  return {
    days: 7,
    activeUsers7d: 0,
    heavyUsers7d: 0,
    usageDaysRecorded7d: 7,
    yesterday: null,
    priorDaysBeforeYesterday: [],
    activeUsersInRange: 0,
    prevActiveUsers: null,
    totalTrialUsers: 0,
    endedUnpaidTrialUsers: 0,
    trialPaidUsers: 0,
    installPageViews: 0,
    webCdnDownloads: 0,
    installConversionComparable: true,
    totalPageViews: 0,
    topNamedPage: null,
    ...overrides,
  }
}

describe('buildUsageFindings', () => {
  it('returns nothing when data is too thin', () => {
    const findings = buildUsageFindings(baseInput({
      activeUsers7d: 3,
      heavyUsers7d: 3,
      yesterday: { dateKey: '2027-01-01', words: 10 },
      priorDaysBeforeYesterday: [200, 200, 200, 200],
      activeUsersInRange: 3,
      prevActiveUsers: 2,
      totalTrialUsers: 2,
      endedUnpaidTrialUsers: 2,
      installPageViews: 15,
      webCdnDownloads: 5,
      totalPageViews: 40,
      topNamedPage: { route: '/install', label: '安装 /install', views: 30 },
    }))
    expect(findings).toEqual([])
  })

  it('reports high and low 7-day retention and stays quiet in the middle band', () => {
    const high = buildUsageFindings(baseInput({
      activeUsers7d: 12,
      heavyUsers7d: 9,
      usageDaysRecorded7d: 7,
    }))
    expect(high).toHaveLength(1)
    expect(high[0]).toMatchObject({
      id: 'retention_7d',
      headline: '用的人用得勤。',
      detail: '12 个人里有 9 个，7 天里用了 4 天以上。',
      href: '#u',
    })

    const low = buildUsageFindings(baseInput({
      activeUsers7d: 10,
      heavyUsers7d: 2,
      usageDaysRecorded7d: 7,
    }))
    expect(low).toHaveLength(1)
    expect(low[0].headline).toBe('连续用的人还不多。')

    const mid = buildUsageFindings(baseInput({
      activeUsers7d: 10,
      heavyUsers7d: 4,
      usageDaysRecorded7d: 7,
    }))
    expect(mid).toEqual([])
  })

  it('reports yesterday word commit swings >= 50% against up to 6 prior days', () => {
    const drop = buildUsageFindings(baseInput({
      yesterday: { dateKey: '2027-01-01', words: 3476 },
      priorDaysBeforeYesterday: [12169, 10145, 21602, 10789],
    }))
    expect(drop).toHaveLength(1)
    expect(drop[0]).toMatchObject({
      id: 'yesterday_words',
      headline: '1 月 1 日少打了 75%。',
      detail: '当天上屏 3,476 词，前 4 天平均 13,676 词。',
      linkLabel: '看上屏词数',
      href: '#u',
    })

    const surge = buildUsageFindings(baseInput({
      yesterday: { dateKey: '2027-01-01', words: 9000 },
      priorDaysBeforeYesterday: [5000, 5000, 5000, 5000, 5000, 5000],
    }))
    expect(surge).toHaveLength(1)
    expect(surge[0].headline).toBe('1 月 1 日多打了 80%。')

    const smallChange = buildUsageFindings(baseInput({
      yesterday: { dateKey: '2027-01-01', words: 4000 },
      priorDaysBeforeYesterday: [5000, 5000, 5000, 5000],
    }))
    expect(smallChange).toEqual([])
  })

  it('reports period-over-period user change only when previous period is fully recorded', () => {
    const missingPrev = buildUsageFindings(baseInput({
      days: 7,
      activeUsersInRange: 20,
      prevActiveUsers: null,
    }))
    expect(missingPrev).toEqual([])

    const growth = buildUsageFindings(baseInput({
      days: 7,
      activeUsersInRange: 15,
      prevActiveUsers: 10,
    }))
    expect(growth).toHaveLength(1)
    expect(growth[0]).toMatchObject({
      id: 'active_users_delta',
      headline: '在用的人比前 7 天多了 50%。',
      detail: '这 7 天有 15 人在用，前 7 天是 10 人。',
      href: '#u',
    })

    const decline = buildUsageFindings(baseInput({
      days: 30,
      activeUsersInRange: 12,
      prevActiveUsers: 20,
    }))
    expect(decline).toHaveLength(1)
    expect(decline[0].headline).toBe('在用的人比前 30 天少了 40%。')
  })

  it('reports ended trials without payment using trial-paid users so counts add up', () => {
    const nonePaid = buildUsageFindings(baseInput({
      totalTrialUsers: 6,
      endedUnpaidTrialUsers: 6,
      trialPaidUsers: 0,
    }))
    expect(nonePaid).toHaveLength(1)
    expect(nonePaid[0]).toMatchObject({
      id: 'ended_unpaid_trials',
      headline: '试用没有转成付费。',
      detail: '6 人试用过 AI，都已到期，没有人付款。',
      linkLabel: '看转化',
      href: '#u',
    })

    const somePaidMostEnded = buildUsageFindings(baseInput({
      totalTrialUsers: 10,
      endedUnpaidTrialUsers: 8,
      trialPaidUsers: 2,
    }))
    expect(somePaidMostEnded).toHaveLength(1)
    expect(somePaidMostEnded[0].headline).toBe('多数试用到期后没有付款。')
    expect(somePaidMostEnded[0].detail).toBe('10 人试用过 AI，8 人已到期未付，2 人已付费。')

    const withActiveTrials = buildUsageFindings(baseInput({
      totalTrialUsers: 10,
      endedUnpaidTrialUsers: 7,
      trialPaidUsers: 1,
    }))
    expect(withActiveTrials).toHaveLength(1)
    expect(withActiveTrials[0].detail).toBe('10 人试用过 AI，7 人已到期未付，1 人已付费，2 人还在试用。')

    const healthyConversion = buildUsageFindings(baseInput({
      totalTrialUsers: 10,
      endedUnpaidTrialUsers: 4,
      trialPaidUsers: 6,
    }))
    expect(healthyConversion).toEqual([])
  })

  it('reports install page conversion and top page when thresholds are met', () => {
    const findings = buildUsageFindings(baseInput({
      installPageViews: 486,
      webCdnDownloads: 150,
      installConversionComparable: true,
      totalPageViews: 1284,
      topNamedPage: { route: '/install', label: '安装 /install', views: 486 },
    }))
    expect(findings.map(f => f.id)).toEqual(['install_conversion', 'top_page'])
    expect(findings[0]).toMatchObject({
      headline: '看了安装页的人，约 31% 点了下载。',
      detail: '安装页访问 486 次，网页下载 150 次。',
      href: '#v',
    })
    expect(findings[1]).toMatchObject({
      headline: '看最多的是安装 /install。',
      detail: '共访问 486 次，占全部访问的 38%。',
      href: '#v',
    })

    // Sub-1% conversion must say 不足 1% instead of 约 0%
    const subOnePct = buildUsageFindings(baseInput({
      installPageViews: 500,
      webCdnDownloads: 1,
      installConversionComparable: true,
    }))
    expect(subOnePct).toHaveLength(1)
    expect(subOnePct[0].headline).toBe('看了安装页的人，不足 1% 点了下载。')

    // Mismatched counting windows suppress install_conversion
    const mismatched = buildUsageFindings(baseInput({
      installPageViews: 500,
      webCdnDownloads: 100,
      installConversionComparable: false,
    }))
    expect(mismatched).toEqual([])
  })

  it('omits 7d retention and yesterday swings for finished months and speaks of 上月 / 上月同期', () => {
    const finishedMonth = buildUsageFindings(baseInput({
      days: undefined,
      period: {
        kind: 'month',
        label: '12 月',
        prevLabel: '上月',
        isRunning: false,
      },
      activeUsers7d: 12,
      heavyUsers7d: 10,
      usageDaysRecorded7d: 7,
      yesterday: { dateKey: '2027-01-01', words: 1000 },
      priorDaysBeforeYesterday: [5000, 5000, 5000, 5000],
      activeUsersInRange: 18,
      prevActiveUsers: 12,
    }))
    expect(finishedMonth.map(f => f.id)).toEqual(['active_users_delta'])
    expect(finishedMonth[0]).toMatchObject({
      headline: '在用的人比上月多了 50%。',
      detail: '12 月有 18 人在用，上月是 12 人。',
    })

    const runningMonth = buildUsageFindings(baseInput({
      days: undefined,
      period: {
        kind: 'month',
        label: '1 月',
        prevLabel: '上月同期',
        isRunning: true,
      },
      activeUsers7d: 12,
      heavyUsers7d: 9,
      usageDaysRecorded7d: 7,
      yesterday: { dateKey: '2027-01-01', words: 9000 },
      priorDaysBeforeYesterday: [5000, 5000, 5000, 5000],
      activeUsersInRange: 15,
      prevActiveUsers: 10,
    }))
    expect(runningMonth.map(f => f.id)).toEqual([
      'retention_7d',
      'yesterday_words',
      'active_users_delta',
    ])
    expect(runningMonth[2]).toMatchObject({
      headline: '在用的人比上月同期多了 50%。',
      detail: '1 月有 15 人在用，上月同期是 10 人。',
    })
  })

  it('reports cross-device, top-words platform, largest platform delta, outdated versions, and low AI acceptance', () => {
    const findings = buildUsageFindings(baseInput({
      crossDevice: { knownPlatformUsers: 12, bothUsers: 4 },
      platformStats: [
        {
          platform: 'macos',
          label: 'macOS',
          activeUsers: 10,
          personDays: 30,
          wordCommits: 60000, // 2000/person-day
          prevActiveUsers: 6,
          aiShownCount: 200,
          aiAcceptedCount: 70, // 35%
        },
        {
          platform: 'windows',
          label: 'Windows',
          activeUsers: 8,
          personDays: 30,
          wordCommits: 24000, // 800/person-day
          prevActiveUsers: 10,
          aiShownCount: 150,
          aiAcceptedCount: 45, // 30%
        },
        {
          platform: 'ios',
          label: 'iPhone',
          activeUsers: 6,
          personDays: 20,
          wordCommits: 8000, // 400/person-day
          prevActiveUsers: null,
          aiShownCount: 100,
          aiAcceptedCount: 12, // 12% vs other 33%
        },
      ],
      versionFreshness: {
        latestStableVersion: '4.0.0',
        versionedUsers: 14,
        outdatedUsers: 5,
      },
    }))

    expect(findings.map(f => f.id)).toEqual([
      'cross_device',
      'platform_top_words',
      'platform_users_delta',
      'outdated_versions',
      'platform_low_ai',
    ])
    expect(findings[0]).toMatchObject({
      id: 'cross_device',
      detail: '12 个人里有 4 个手机和电脑都在用。',
      href: '#u',
    })
    expect(findings[1]).toMatchObject({
      id: 'platform_top_words',
      headline: 'macOS 上每人每天打得最多。',
      detail: 'macOS 平均每人每天上屏 2,000 词，全部系统平均 1,150 词。',
    })
    expect(findings[2]).toMatchObject({
      id: 'platform_users_delta',
      headline: 'macOS 在用的人比前 7 天多了 67%。',
      detail: '这 7 天有 10 人，前 7 天是 6 人。',
    })
    expect(findings[3]).toMatchObject({
      id: 'outdated_versions',
      headline: '还有 5 个人在用 4.0.0 之前的版本。',
    })
    expect(findings[4]).toMatchObject({
      id: 'platform_low_ai',
      headline: 'iPhone 的 AI 采用明显偏低。',
    })
  })

  it('suppresses platform findings when compared groups have fewer than 5 people', () => {
    const thin = buildUsageFindings(baseInput({
      crossDevice: { knownPlatformUsers: 4, bothUsers: 2 },
      platformStats: [
        {
          platform: 'macos',
          label: 'macOS',
          activeUsers: 4,
          personDays: 10,
          wordCommits: 20000,
          prevActiveUsers: 4,
          aiShownCount: 100,
          aiAcceptedCount: 40,
        },
        {
          platform: 'ios',
          label: 'iPhone',
          activeUsers: 4,
          personDays: 10,
          wordCommits: 2000,
          prevActiveUsers: 4,
          aiShownCount: 100,
          aiAcceptedCount: 5,
        },
      ],
      versionFreshness: {
        latestStableVersion: '4.0.0',
        versionedUsers: 4,
        outdatedUsers: 4,
      },
    }))
    expect(thin).toEqual([])
  })
})
