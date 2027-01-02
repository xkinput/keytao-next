import { prisma } from '@/lib/prisma'
import { aiCalendar } from './aiEntitlement'
import { WORD_COMMITS_START_DATE } from './usageFindings'

const DAY_MS = 86_400_000
const MAX_BATCH_DELTA = 5_000

export const AI_METRIC_KEYS = [
  'wordCommits',
  'spaceWordCommits',
  'tabWordCommits',
  'aiShownCount',
  'aiAcceptedCount',
  'aiAcceptedTabCount',
  'aiAcceptedSpaceCount',
  'aiAcceptedOtherCount',
  'aiCorrectionShownCount',
  'aiCorrectionAcceptedCount',
] as const

export type AiMetricKey = (typeof AI_METRIC_KEYS)[number]
export type AiMetricsDelta = Record<AiMetricKey, number>

export const AI_CLIENT_PLATFORMS = ['macos', 'windows', 'linux', 'android', 'ios'] as const
export type KnownClientPlatform = (typeof AI_CLIENT_PLATFORMS)[number]
export type AiClientPlatform = KnownClientPlatform | 'unknown'

const ALLOWED_CLIENT_PLATFORMS = new Set<string>(AI_CLIENT_PLATFORMS)
const STRICT_CLIENT_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const MAX_CLIENT_VERSION_LENGTH = 32

export interface AiMetricsClientInfo {
  platform: AiClientPlatform
  version: string
}

export function parseClientPlatformHeader(raw: string | null | undefined): AiClientPlatform {
  const trimmed = raw?.trim()
  if (trimmed && ALLOWED_CLIENT_PLATFORMS.has(trimmed)) {
    return trimmed as KnownClientPlatform
  }
  return 'unknown'
}

export function parseClientVersionHeader(raw: string | null | undefined): string {
  const trimmed = raw?.trim()
  if (!trimmed || trimmed.length > MAX_CLIENT_VERSION_LENGTH) return ''
  const normalized = trimmed.replace(/^v/i, '')
  if (!normalized || normalized.length > MAX_CLIENT_VERSION_LENGTH) return ''
  return STRICT_CLIENT_VERSION_PATTERN.test(normalized) ? normalized : ''
}

const ALLOWED_KEYS = new Set<string>(AI_METRIC_KEYS)

export type AdoptionQualityLevel = 'insufficient_data' | 'excellent' | 'good' | 'needs_tuning'

export interface AdoptionMetricsSummary {
  wordCommits: number
  spaceWordCommits: number
  tabWordCommits: number
  aiShownCount: number
  aiAcceptedCount: number
  aiAcceptedTabCount: number
  aiAcceptedSpaceCount: number
  aiAcceptedOtherCount: number
  aiCorrectionShownCount: number
  aiCorrectionAcceptedCount: number
  /** Percentage in [0, 1], null when aiShownCount === 0 */
  adoptionRate: number | null
  /** Percentage in [0, 1], null when aiCorrectionShownCount === 0 */
  correctionAdoptionRate: number | null
  /** Share of total word commits coming from AI suggestions, null when wordCommits === 0 */
  aiContributionRate: number | null
  qualityLevel: AdoptionQualityLevel
  qualityLabel: string
}

export interface DailyAdoptionPoint extends AdoptionMetricsSummary {
  dateKey: string
}

export function emptyMetricsDelta(): AiMetricsDelta {
  return {
    wordCommits: 0,
    spaceWordCommits: 0,
    tabWordCommits: 0,
    aiShownCount: 0,
    aiAcceptedCount: 0,
    aiAcceptedTabCount: 0,
    aiAcceptedSpaceCount: 0,
    aiAcceptedOtherCount: 0,
    aiCorrectionShownCount: 0,
    aiCorrectionAcceptedCount: 0,
  }
}

export function isNonZeroDelta(delta: AiMetricsDelta): boolean {
  return AI_METRIC_KEYS.some(key => delta[key] > 0)
}

/**
 * Strictly parses a privacy-safe count-only metrics batch.
 * Rejects any extra/string keys so word text can never be sent or persisted.
 */
export function parseAiMetricsDelta(body: unknown): AiMetricsDelta | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const record = body as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length === 0 || keys.some(key => !ALLOWED_KEYS.has(key))) return null

  const delta = emptyMetricsDelta()
  for (const key of AI_METRIC_KEYS) {
    const raw = record[key]
    if (raw === undefined) continue
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > MAX_BATCH_DELTA) {
      return null
    }
    delta[key] = raw
  }

  // Enforce internal consistency so forged counters cannot skew accuracy above 100%.
  const splitAccepted = delta.aiAcceptedTabCount + delta.aiAcceptedSpaceCount + delta.aiAcceptedOtherCount
  if (splitAccepted > delta.aiAcceptedCount) {
    delta.aiAcceptedCount = Math.min(MAX_BATCH_DELTA, splitAccepted)
  }
  const minWordCommits = Math.max(
    delta.spaceWordCommits + delta.tabWordCommits,
    delta.aiAcceptedCount,
  )
  if (delta.wordCommits < minWordCommits) {
    delta.wordCommits = Math.min(MAX_BATCH_DELTA, minWordCommits)
  }

  return delta
}

function ratio(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null
  return Math.min(1, Math.max(0, numerator / denominator))
}

export function classifyAdoptionQuality(
  aiShownCount: number,
  adoptionRate: number | null,
): { qualityLevel: AdoptionQualityLevel; qualityLabel: string } {
  if (aiShownCount < 20 || adoptionRate === null) {
    return { qualityLevel: 'insufficient_data', qualityLabel: '数据还少' }
  }
  if (adoptionRate >= 0.30) {
    return { qualityLevel: 'excellent', qualityLabel: '采用率高' }
  }
  if (adoptionRate >= 0.15) {
    return { qualityLevel: 'good', qualityLabel: '采用率一般' }
  }
  return { qualityLevel: 'needs_tuning', qualityLabel: '采用率偏低' }
}

export function summarizeAdoption(raw?: Partial<Record<AiMetricKey, number | null>> | null): AdoptionMetricsSummary {
  const wordCommits = Math.max(0, Number(raw?.wordCommits ?? 0))
  const spaceWordCommits = Math.max(0, Number(raw?.spaceWordCommits ?? 0))
  const tabWordCommits = Math.max(0, Number(raw?.tabWordCommits ?? 0))
  const aiShownCount = Math.max(0, Number(raw?.aiShownCount ?? 0))
  const aiAcceptedCount = Math.max(0, Number(raw?.aiAcceptedCount ?? 0))
  const aiAcceptedTabCount = Math.max(0, Number(raw?.aiAcceptedTabCount ?? 0))
  const aiAcceptedSpaceCount = Math.max(0, Number(raw?.aiAcceptedSpaceCount ?? 0))
  const aiAcceptedOtherCount = Math.max(0, Number(raw?.aiAcceptedOtherCount ?? 0))
  const aiCorrectionShownCount = Math.max(0, Number(raw?.aiCorrectionShownCount ?? 0))
  const aiCorrectionAcceptedCount = Math.max(0, Number(raw?.aiCorrectionAcceptedCount ?? 0))

  const adoptionRate = ratio(aiAcceptedCount, aiShownCount)
  const correctionAdoptionRate = ratio(aiCorrectionAcceptedCount, aiCorrectionShownCount)
  const aiContributionRate = ratio(aiAcceptedCount, wordCommits)
  const { qualityLevel, qualityLabel } = classifyAdoptionQuality(aiShownCount, adoptionRate)

  return {
    wordCommits,
    spaceWordCommits,
    tabWordCommits,
    aiShownCount,
    aiAcceptedCount,
    aiAcceptedTabCount,
    aiAcceptedSpaceCount,
    aiAcceptedOtherCount,
    aiCorrectionShownCount,
    aiCorrectionAcceptedCount,
    adoptionRate,
    correctionAdoptionRate,
    aiContributionRate,
    qualityLevel,
    qualityLabel,
  }
}

export const ADOPTION_SUM_FIELDS = {
  wordCommits: true,
  spaceWordCommits: true,
  tabWordCommits: true,
  aiShownCount: true,
  aiAcceptedCount: true,
  aiAcceptedTabCount: true,
  aiAcceptedSpaceCount: true,
  aiAcceptedOtherCount: true,
  aiCorrectionShownCount: true,
  aiCorrectionAcceptedCount: true,
} as const

export async function recordAiMetricsDelta(
  userId: number,
  delta: AiMetricsDelta,
  nowOrOptions?: Date | { now?: Date; platform?: AiClientPlatform; version?: string },
): Promise<void> {
  if (!isNonZeroDelta(delta)) return
  const now = nowOrOptions instanceof Date ? nowOrOptions : (nowOrOptions?.now ?? new Date())
  const platform = nowOrOptions instanceof Date
    ? 'unknown'
    : parseClientPlatformHeader(nowOrOptions?.platform)
  const version = nowOrOptions instanceof Date
    ? ''
    : parseClientVersionHeader(nowOrOptions?.version)
  const { dateKey } = aiCalendar(now)

  await prisma.$transaction([
    prisma.aiUsageDaily.upsert({
      where: { userId_dateKey: { userId, dateKey } },
      create: {
        userId,
        dateKey,
        ...delta,
      },
      update: {
        ...(delta.wordCommits ? { wordCommits: { increment: delta.wordCommits } } : {}),
        ...(delta.spaceWordCommits ? { spaceWordCommits: { increment: delta.spaceWordCommits } } : {}),
        ...(delta.tabWordCommits ? { tabWordCommits: { increment: delta.tabWordCommits } } : {}),
        ...(delta.aiShownCount ? { aiShownCount: { increment: delta.aiShownCount } } : {}),
        ...(delta.aiAcceptedCount ? { aiAcceptedCount: { increment: delta.aiAcceptedCount } } : {}),
        ...(delta.aiAcceptedTabCount ? { aiAcceptedTabCount: { increment: delta.aiAcceptedTabCount } } : {}),
        ...(delta.aiAcceptedSpaceCount ? { aiAcceptedSpaceCount: { increment: delta.aiAcceptedSpaceCount } } : {}),
        ...(delta.aiAcceptedOtherCount ? { aiAcceptedOtherCount: { increment: delta.aiAcceptedOtherCount } } : {}),
        ...(delta.aiCorrectionShownCount ? { aiCorrectionShownCount: { increment: delta.aiCorrectionShownCount } } : {}),
        ...(delta.aiCorrectionAcceptedCount ? { aiCorrectionAcceptedCount: { increment: delta.aiCorrectionAcceptedCount } } : {}),
      },
    }),
    prisma.aiUsageClientDaily.upsert({
      where: {
        userId_dateKey_platform_version: { userId, dateKey, platform, version },
      },
      create: {
        userId,
        dateKey,
        platform,
        version,
        wordCommits: delta.wordCommits,
        aiShownCount: delta.aiShownCount,
        aiAcceptedCount: delta.aiAcceptedCount,
      },
      update: {
        ...(delta.wordCommits ? { wordCommits: { increment: delta.wordCommits } } : {}),
        ...(delta.aiShownCount ? { aiShownCount: { increment: delta.aiShownCount } } : {}),
        ...(delta.aiAcceptedCount ? { aiAcceptedCount: { increment: delta.aiAcceptedCount } } : {}),
      },
    }),
  ])
}

export async function getUserAdoptionSummary(userId: number, now = new Date()) {
  const { dateKey, monthKey } = aiCalendar(now)
  const [todayRow, monthAgg, totalAgg] = await Promise.all([
    prisma.aiUsageDaily.findUnique({
      where: { userId_dateKey: { userId, dateKey } },
      select: ADOPTION_SUM_FIELDS,
    }),
    prisma.aiUsageDaily.aggregate({
      where: { userId, dateKey: { startsWith: monthKey } },
      _sum: ADOPTION_SUM_FIELDS,
    }),
    prisma.aiUsageDaily.aggregate({
      where: { userId },
      _sum: ADOPTION_SUM_FIELDS,
    }),
  ])
  return {
    today: summarizeAdoption(todayRow),
    month: summarizeAdoption(monthAgg._sum),
    total: summarizeAdoption(totalAgg._sum),
  }
}

export async function getGlobalAdoptionOverview(now = new Date()) {
  const { dateKey } = aiCalendar(now)
  const last7Start = aiCalendar(new Date(now.getTime() - 6 * DAY_MS)).dateKey
  const last14Start = aiCalendar(new Date(now.getTime() - 13 * DAY_MS)).dateKey
  const last30Start = aiCalendar(new Date(now.getTime() - 29 * DAY_MS)).dateKey

  const [todayAgg, last7Agg, last30Agg, totalAgg, dailyRows, activeUsersRows] = await Promise.all([
    prisma.aiUsageDaily.aggregate({ where: { dateKey }, _sum: ADOPTION_SUM_FIELDS }),
    prisma.aiUsageDaily.aggregate({ where: { dateKey: { gte: last7Start, lte: dateKey } }, _sum: ADOPTION_SUM_FIELDS }),
    prisma.aiUsageDaily.aggregate({ where: { dateKey: { gte: last30Start, lte: dateKey } }, _sum: ADOPTION_SUM_FIELDS }),
    prisma.aiUsageDaily.aggregate({ _sum: ADOPTION_SUM_FIELDS }),
    prisma.aiUsageDaily.groupBy({
      by: ['dateKey'],
      where: { dateKey: { gte: last14Start, lte: dateKey } },
      _sum: ADOPTION_SUM_FIELDS,
      orderBy: { dateKey: 'desc' },
    }),
    prisma.aiUsageDaily.groupBy({
      by: ['userId'],
      where: {
        dateKey: { gte: last30Start, lte: dateKey },
        OR: [{ wordCommits: { gt: 0 } }, { aiShownCount: { gt: 0 } }],
      },
    }),
  ])

  const dailySeries: DailyAdoptionPoint[] = (dailyRows ?? []).map(row => ({
    dateKey: row.dateKey,
    ...summarizeAdoption(row?._sum),
  }))

  return {
    today: summarizeAdoption(todayAgg?._sum),
    last7Days: summarizeAdoption(last7Agg?._sum),
    last30Days: summarizeAdoption(last30Agg?._sum),
    total: summarizeAdoption(totalAgg?._sum),
    activeReportingUsers30d: (activeUsersRows ?? []).length,
    dailySeries,
    countingStartDate: WORD_COMMITS_START_DATE,
    last30CountingSince: last30Start < WORD_COMMITS_START_DATE ? WORD_COMMITS_START_DATE : null,
  }
}
