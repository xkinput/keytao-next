import type { AppPlatformId } from '@/lib/appReleases'
import { formatMonthDayZh } from '@/lib/services/usageFindings'
import type { ComparisonTarget, UsageRangeDays } from '@/lib/services/usageStats'

const SHANGHAI_OFFSET_MS = 8 * 3_600_000
const MONTH_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/
const ALLOWED_PLATFORMS = new Set<AppPlatformId>(['macos', 'windows', 'linux', 'android', 'ios'])

export type UsageSelection =
  | { mode: 'days'; days: UsageRangeDays; platform?: AppPlatformId }
  | { mode: 'month'; month: string; platform?: AppPlatformId }

export function computeVerticalAxisStep(barCount: number): number {
  if (barCount <= 7) return 1
  if (barCount <= 14) return 2
  return Math.ceil(barCount / 6)
}

export function computeMonthlyAxisStep(barCount: number): number {
  if (barCount <= 4) return 1
  if (barCount <= 8) return 2
  return 3
}

export function formatCountingSince(dateKey: string | null | undefined): string | null {
  if (!dateKey) return null
  return `从 ${formatMonthDayZh(dateKey)}起统计`
}

export function formatGithubDeltaLabel(delta: number | null): string {
  if (delta === null) return '次日起统计'
  return `${Math.round(delta).toLocaleString('en-US')} 次`
}

export function formatActiveDaysAxisLabel(label: string): string {
  return label.includes('–') ? label.replace(/\s*天$/, '') : label
}

export function formatUpdatedAtZh(iso: string | null | undefined): string | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return null
  const shanghai = new Date(ms + SHANGHAI_OFFSET_MS)
  const hh = String(shanghai.getUTCHours()).padStart(2, '0')
  const mm = String(shanghai.getUTCMinutes()).padStart(2, '0')
  return `更新于 ${hh}:${mm}`
}

export function formatYearMonthZh(monthKey: string): string {
  const parts = monthKey.split('-')
  if (parts.length !== 2) return monthKey
  return `${Number(parts[0])} 年 ${Number(parts[1])} 月`
}

export function formatShortMonthZh(monthKey: string): string {
  const parts = monthKey.split('-')
  if (parts.length !== 2) return monthKey
  return `${Number(parts[1])} 月`
}

export function shiftMonthKeyClient(monthKey: string, deltaMonths: number): string {
  const [y, m] = monthKey.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + deltaMonths, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

export function currentShanghaiMonthKey(now = new Date()): string {
  return new Date(now.getTime() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 7)
}

export function formatPrevComparison(
  current: number,
  prev: number | null,
  target: ComparisonTarget = '上期',
): string | null {
  if (prev === null) return null
  if (prev === 0) return current > 0 ? `${target}为 0` : `与${target}持平`
  const pct = Math.round(((current - prev) / prev) * 100)
  if (pct === 0) return `与${target}持平`
  return pct > 0 ? `较${target} +${pct}%` : `较${target} ${pct}%`
}

export function parseUsageSelectionFromSearch(search: string): UsageSelection {
  const params = new URLSearchParams(search)
  const rawPlatform = params.get('platform')
  const platform = rawPlatform && ALLOWED_PLATFORMS.has(rawPlatform as AppPlatformId)
    ? (rawPlatform as AppPlatformId)
    : undefined
  const rawMonth = params.get('month')
  if (rawMonth && MONTH_KEY_RE.test(rawMonth)) {
    return platform ? { mode: 'month', month: rawMonth, platform } : { mode: 'month', month: rawMonth }
  }
  const rawRange = params.get('range')
  if (rawRange === '7' || rawRange === '30' || rawRange === '90') {
    const days = Number(rawRange) as UsageRangeDays
    return platform ? { mode: 'days', days, platform } : { mode: 'days', days }
  }
  return platform ? { mode: 'days', days: 7, platform } : { mode: 'days', days: 7 }
}

export function buildUsageSearchQuery(selection: UsageSelection): string {
  const platformPart = selection.platform ? `&platform=${encodeURIComponent(selection.platform)}` : ''
  if (selection.mode === 'month') {
    return `?month=${encodeURIComponent(selection.month)}${platformPart}`
  }
  return `?range=${selection.days}${platformPart}`
}
