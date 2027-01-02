export interface UsageFinding {
  id:
    | 'retention_7d'
    | 'yesterday_words'
    | 'active_users_delta'
    | 'ended_unpaid_trials'
    | 'install_conversion'
    | 'top_page'
  headline: string
  detail: string
  linkLabel: string
  href: '#u' | '#d' | '#v'
}

export interface UsageFindingsPeriod {
  kind: 'days' | 'month'
  /** Current period phrase, e.g. '这 7 天' or '1 月'. */
  label: string
  /** Previous period phrase, e.g. '前 7 天', '上月', or '上月同期'. */
  prevLabel: string
  /** True for rolling day ranges and the running month; false for finished past months. */
  isRunning: boolean
}

export interface UsageFindingsInput {
  days?: 7 | 30 | 90
  period?: UsageFindingsPeriod
  /** Active users in the last 7 days (wordCommits > 0). */
  activeUsers7d: number
  /** Users who used the IME on >= 4 of the last 7 days. */
  heavyUsers7d: number
  /** Number of recorded days in the last 7 days for wordCommits. */
  usageDaysRecorded7d: number
  /** Yesterday's dateKey (YYYY-MM-DD) and word commits, if recorded. */
  yesterday: { dateKey: string; words: number } | null
  /** Up to 6 recorded days strictly before yesterday (non-empty only for days on/after counting began). */
  priorDaysBeforeYesterday: number[]
  /** Active users in the selected range. */
  activeUsersInRange: number
  /** Active users in the previous period of equal length, or null if either period is incomplete. */
  prevActiveUsers: number | null
  /** Users who ever claimed/used a trial. */
  totalTrialUsers: number
  /** Users whose trial ended and who have no paid non-sponsor order. */
  endedUnpaidTrialUsers: number
  /** Distinct users who had a trial and also have a paid non-sponsor order. */
  trialPaidUsers: number
  /** Views of /install in the selected range. */
  installPageViews: number
  /** Web CDN downloads (client === 'web') in the selected range. */
  webCdnDownloads: number
  /** True only when page views and CDN downloads cover the same counting window in range. */
  installConversionComparable: boolean
  /** Total website page views in the selected range. */
  totalPageViews: number
  /** Top named page (excluding '其他') in the selected range. */
  topNamedPage: { route: string; label: string; views: number } | null
}

function fmt(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

export function formatMonthDayZh(dateKey: string): string {
  const parts = dateKey.split('-')
  if (parts.length !== 3) return dateKey
  const month = Number(parts[1])
  const day = Number(parts[2])
  if (!Number.isInteger(month) || !Number.isInteger(day)) return dateKey
  return `${month} 月 ${day} 日`
}

/**
 * Pure rule engine that produces plain Chinese findings for the admin usage page.
 * Every rule enforces a minimum data threshold so thin data emits no noise.
 */
export function buildUsageFindings(input: UsageFindingsInput): UsageFinding[] {
  const findings: UsageFinding[] = []
  const period: UsageFindingsPeriod = input.period ?? {
    kind: 'days',
    label: `这 ${input.days ?? 7} 天`,
    prevLabel: `前 ${input.days ?? 7} 天`,
    isRunning: true,
  }

  // 1. Share of people who used the IME on >= 4 of the last 7 days (rolling ranges and running month only)
  if (period.isRunning && input.usageDaysRecorded7d >= 7 && input.activeUsers7d >= 5) {
    const share = input.heavyUsers7d / input.activeUsers7d
    if (share >= 0.5) {
      findings.push({
        id: 'retention_7d',
        headline: '用的人用得勤。',
        detail: `${fmt(input.activeUsers7d)} 个人里有 ${fmt(input.heavyUsers7d)} 个，7 天里用了 4 天以上。`,
        linkLabel: '看用户',
        href: '#u',
      })
    } else if (share <= 0.25) {
      findings.push({
        id: 'retention_7d',
        headline: '连续用的人还不多。',
        detail: `${fmt(input.activeUsers7d)} 个人里有 ${fmt(input.heavyUsers7d)} 个，7 天里用了 4 天以上。`,
        linkLabel: '看用户',
        href: '#u',
      })
    }
  }

  // 2. Yesterday word commits against the average of up to 6 days before (>= 50% change; rolling ranges and running month only)
  if (period.isRunning && input.yesterday && input.priorDaysBeforeYesterday.length >= 3) {
    const prior = input.priorDaysBeforeYesterday.slice(-6)
    const priorAvg = prior.reduce((sum, v) => sum + v, 0) / prior.length
    if (priorAvg >= 500) {
      const changeRatio = (input.yesterday.words - priorAvg) / priorAvg
      if (Math.abs(changeRatio) >= 0.5) {
        const pct = Math.round(Math.abs(changeRatio) * 100)
        const dateLabel = formatMonthDayZh(input.yesterday.dateKey)
        const verb = changeRatio < 0 ? '少打了' : '多打了'
        findings.push({
          id: 'yesterday_words',
          headline: `${dateLabel}${verb} ${pct}%。`,
          detail: `当天上屏 ${fmt(input.yesterday.words)} 词，前 ${prior.length} 天平均 ${fmt(priorAvg)} 词。`,
          linkLabel: '看上屏词数',
          href: '#u',
        })
      }
    }
  }

  // 3. Active users against the previous period (only when both periods are fully recorded)
  if (input.prevActiveUsers !== null && input.prevActiveUsers >= 5) {
    const diff = input.activeUsersInRange - input.prevActiveUsers
    const ratio = diff / input.prevActiveUsers
    if (Math.abs(ratio) >= 0.2 && Math.abs(diff) >= 2) {
      const pct = Math.round(Math.abs(ratio) * 100)
      const direction = diff > 0 ? '多了' : '少了'
      findings.push({
        id: 'active_users_delta',
        headline: `在用的人比${period.prevLabel}${direction} ${pct}%。`,
        detail: `${period.label}有 ${fmt(input.activeUsersInRange)} 人在用，${period.prevLabel}是 ${fmt(input.prevActiveUsers)} 人。`,
        linkLabel: '看用户',
        href: '#u',
      })
    }
  }

  // 4. Trials that ended without a payment
  if (input.endedUnpaidTrialUsers >= 3 && input.totalTrialUsers >= 3) {
    if (input.trialPaidUsers === 0) {
      const allEnded = input.endedUnpaidTrialUsers >= input.totalTrialUsers
      findings.push({
        id: 'ended_unpaid_trials',
        headline: allEnded ? '试用没有转成付费。' : '试用还没有转成付费。',
        detail: allEnded
          ? `${fmt(input.totalTrialUsers)} 人试用过 AI，都已到期，没有人付款。`
          : `${fmt(input.totalTrialUsers)} 人试用过 AI，其中 ${fmt(input.endedUnpaidTrialUsers)} 人已到期，还没有人付款。`,
        linkLabel: '看转化',
        href: '#u',
      })
    } else if (input.endedUnpaidTrialUsers / input.totalTrialUsers >= 0.7) {
      const activeTrialUsers = Math.max(
        0,
        input.totalTrialUsers - input.endedUnpaidTrialUsers - input.trialPaidUsers,
      )
      findings.push({
        id: 'ended_unpaid_trials',
        headline: '多数试用到期后没有付款。',
        detail: activeTrialUsers > 0
          ? `${fmt(input.totalTrialUsers)} 人试用过 AI，${fmt(input.endedUnpaidTrialUsers)} 人已到期未付，${fmt(input.trialPaidUsers)} 人已付费，${fmt(activeTrialUsers)} 人还在试用。`
          : `${fmt(input.totalTrialUsers)} 人试用过 AI，${fmt(input.endedUnpaidTrialUsers)} 人已到期未付，${fmt(input.trialPaidUsers)} 人已付费。`,
        linkLabel: '看转化',
        href: '#u',
      })
    }
  }

  // 5. Web downloads against views of /install
  if (
    input.installConversionComparable
    && input.installPageViews >= 20
    && input.webCdnDownloads >= 1
  ) {
    const rate = input.webCdnDownloads / input.installPageViews
    if (rate <= 1) {
      const pct = Math.round(rate * 100)
      findings.push({
        id: 'install_conversion',
        headline: pct < 1
          ? '看了安装页的人，不足 1% 点了下载。'
          : `看了安装页的人，约 ${pct}% 点了下载。`,
        detail: `安装页访问 ${fmt(input.installPageViews)} 次，网页下载 ${fmt(input.webCdnDownloads)} 次。`,
        linkLabel: '看访问',
        href: '#v',
      })
    } else {
      findings.push({
        id: 'install_conversion',
        headline: `网页下载次数高于安装页访问。`,
        detail: `安装页访问 ${fmt(input.installPageViews)} 次，网页下载 ${fmt(input.webCdnDownloads)} 次。`,
        linkLabel: '看访问',
        href: '#v',
      })
    }
  }

  // 6. The page with most views
  if (
    input.totalPageViews >= 50
    && input.topNamedPage
    && input.topNamedPage.views / input.totalPageViews >= 0.25
  ) {
    const sharePct = Math.round((input.topNamedPage.views / input.totalPageViews) * 100)
    findings.push({
      id: 'top_page',
      headline: `看最多的是${input.topNamedPage.label}。`,
      detail: `共访问 ${fmt(input.topNamedPage.views)} 次，占全部访问的 ${sharePct}%。`,
      linkLabel: '看访问',
      href: '#v',
    })
  }

  return findings
}
