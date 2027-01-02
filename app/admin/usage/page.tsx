'use client'

import { useState, useCallback, useEffect, type FocusEvent, type MouseEvent } from 'react'
import { Button, Spinner } from '@/lib/heroui-compat'
import { useAPI } from '@/lib/hooks/useSWR'
import type { AppPlatformId } from '@/lib/appReleases'
import type { AdminUsageResponse, MonthlyUsageDatum, UsageRangeDays } from '@/lib/services/usageStats'
import {
  buildUsageSearchQuery,
  computeMonthlyAxisStep,
  computeVerticalAxisStep,
  currentShanghaiMonthKey,
  formatActiveDaysAxisLabel,
  formatGithubDeltaLabel,
  formatPrevComparison,
  formatShortMonthZh,
  formatUpdatedAtZh,
  formatYearMonthZh,
  parseUsageSelectionFromSearch,
  shiftMonthKeyClient,
  type UsageSelection,
} from './chartHelpers'

const RANGE_OPTIONS: ReadonlyArray<{ days: UsageRangeDays; label: string }> = [
  { days: 7, label: '近 7 天' },
  { days: 30, label: '近 30 天' },
  { days: 90, label: '近 90 天' },
]

const PLATFORM_OPTIONS: ReadonlyArray<{ platform: AppPlatformId | null; label: string }> = [
  { platform: null, label: '全部系统' },
  { platform: 'macos', label: 'macOS' },
  { platform: 'windows', label: 'Windows' },
  { platform: 'linux', label: 'Linux' },
  { platform: 'android', label: 'Android' },
  { platform: 'ios', label: 'iPhone' },
]

const AUTO_REFRESH_INTERVAL_MS = 60_000

interface TooltipState {
  text: string
  x: number
  y: number
}

function fmt(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

function formatMonthDay(dateKey: string): string {
  const parts = dateKey.split('-')
  if (parts.length !== 3) return dateKey
  return `${Number(parts[1])} 月 ${Number(parts[2])} 日`
}

function formatCountingSince(dateKey: string | null): string | null {
  if (!dateKey) return null
  return `从 ${formatMonthDay(dateKey)}起统计`
}

function clampTooltipX(rawX: number): number {
  return Math.min(Math.max(12, rawX), Math.max(12, window.innerWidth - 280))
}

interface VerticalBarDatum {
  key: string
  axisLabel: string
  value: number
  tooltip: string
}

function VerticalBarChart({
  data,
  showAllValues,
  axisStep,
  emptyText,
  onShowTooltip,
  onHideTooltip,
}: {
  data: VerticalBarDatum[]
  showAllValues: boolean
  axisStep?: number
  emptyText: string
  onShowTooltip: (text: string, x: number, y: number) => void
  onHideTooltip: () => void
}) {
  const maxVal = data.reduce((m, item) => (item.value > m ? item.value : m), 0)
  if (data.length === 0 || maxVal === 0) {
    return (
      <div className="mt-4 flex h-[174px] items-center justify-center rounded-lg border border-dashed border-default-200 text-[13px] text-default-500">
        {emptyText}
      </div>
    )
  }

  const maxIndex = data.findIndex(item => item.value === maxVal)
  const dense = data.length > 14
  const effectiveAxisStep = axisStep ?? computeVerticalAxisStep(data.length)

  const handleMouse = (item: VerticalBarDatum) => (e: MouseEvent<HTMLDivElement>) => {
    const x = clampTooltipX(e.clientX + 12)
    const y = Math.max(8, e.clientY - 38)
    onShowTooltip(item.tooltip, x, y)
  }

  const handleFocus = (item: VerticalBarDatum) => (e: FocusEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = clampTooltipX(rect.left)
    const y = Math.max(8, rect.top - 36)
    onShowTooltip(item.tooltip, x, y)
  }

  return (
    <div className="mt-4">
      <div
        className={`flex h-[150px] items-end border-b border-default-200 ${dense ? 'gap-0.5' : 'gap-1.5'}`}
        role="list"
      >
        {data.map((item, idx) => {
          const isPeak = idx === maxIndex
          const isLast = idx === data.length - 1
          const peakTooCloseToLast = dense && maxIndex >= data.length - 3 && maxIndex < data.length - 1
          const showLabel = showAllValues || isPeak || (isLast && !peakTooCloseToLast)
          const barHeight = item.value > 0 ? Math.max(2, Math.round((item.value / maxVal) * 124)) : 0
          const labelAlign = dense && isLast ? 'self-end' : dense && idx === 0 ? 'self-start' : ''

          return (
            <div
              key={item.key}
              role="listitem"
              tabIndex={0}
              aria-label={item.tooltip}
              onMouseEnter={handleMouse(item)}
              onMouseMove={handleMouse(item)}
              onMouseLeave={onHideTooltip}
              onFocus={handleFocus(item)}
              onBlur={onHideTooltip}
              onKeyDown={e => {
                if (e.key === 'Escape') onHideTooltip()
              }}
              className="group flex h-full min-w-0 flex-1 cursor-default flex-col items-center justify-end rounded-sm focus-visible:outline-2 focus-visible:outline-primary"
            >
              <span className={`mb-0.5 min-h-[18px] whitespace-nowrap text-[12px] leading-[18px] text-foreground ${labelAlign}`}>
                {showLabel ? fmt(item.value) : ''}
              </span>
              <span
                className="block w-full max-w-[24px] rounded-t-[4px] bg-primary transition-[filter] duration-150 group-hover:brightness-115 group-focus-visible:brightness-115"
                style={{ height: `${barHeight}px` }}
              />
            </div>
          )
        })}
      </div>
      <div className={`mt-1 flex ${dense ? 'gap-0.5' : 'gap-1.5'}`} aria-hidden="true">
        {data.map((item, idx) => {
          const showTick = (data.length - 1 - idx) % effectiveAxisStep === 0
          const justifyClass = dense && idx === data.length - 1
            ? 'justify-end'
            : dense && idx === 0
              ? 'justify-start'
              : 'justify-center'
          return (
            <span
              key={item.key}
              className={`flex min-w-0 flex-1 overflow-visible whitespace-nowrap text-[12px] text-default-500 ${justifyClass}`}
            >
              {showTick ? item.axisLabel : ''}
            </span>
          )
        })}
      </div>
    </div>
  )
}

interface MonthlyBarItem {
  month: string
  axisLabel: string
  fullLabel: string
  value: number | null
}

function MonthlyMiniBarChart({
  title,
  unit,
  items,
  selectedMonth,
  emptyText = '暂无记录',
  onSelectMonth,
  onShowTooltip,
  onHideTooltip,
}: {
  title: string
  unit: string
  items: MonthlyBarItem[]
  selectedMonth: string
  emptyText?: string
  onSelectMonth: (month: string) => void
  onShowTooltip: (text: string, x: number, y: number) => void
  onHideTooltip: () => void
}) {
  const maxVal = items.reduce((m, item) => (item.value !== null && item.value > m ? item.value : m), 0)
  if (items.length === 0 || maxVal === 0) {
    return (
      <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
        <h3 className="text-[14px] font-semibold text-foreground">{title}</h3>
        <div className="mt-3 flex h-[118px] items-center justify-center rounded-lg border border-dashed border-default-200 text-[13px] text-default-500">
          {emptyText}
        </div>
      </div>
    )
  }

  const axisStep = computeMonthlyAxisStep(items.length)
  const dense = items.length > 8

  const handleMouse = (tooltip: string) => (e: MouseEvent<HTMLButtonElement>) => {
    const x = clampTooltipX(e.clientX + 12)
    const y = Math.max(8, e.clientY - 38)
    onShowTooltip(tooltip, x, y)
  }

  const handleFocus = (tooltip: string) => (e: FocusEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = clampTooltipX(rect.left)
    const y = Math.max(8, rect.top - 36)
    onShowTooltip(tooltip, x, y)
  }

  return (
    <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
      <h3 className="text-[14px] font-semibold text-foreground">{title}</h3>
      <div className="mt-3">
        <div
          role="group"
          aria-label={`${title}，按月`}
          className={`flex h-[96px] items-end border-b border-default-200 ${dense ? 'gap-0.5' : 'gap-1.5'}`}
        >
          {items.map(item => {
            if (item.value === null) {
              return (
                <div
                  key={item.month}
                  aria-hidden="true"
                  className="flex h-full min-w-0 flex-1 flex-col items-center justify-end"
                />
              )
            }

            const isSelected = item.month === selectedMonth
            const tooltip = `${item.fullLabel}　${fmt(item.value)} ${unit}`
            const barHeight = item.value > 0 ? Math.max(3, Math.round((item.value / maxVal) * 86)) : 0

            return (
              <button
                key={item.month}
                type="button"
                aria-pressed={isSelected}
                aria-label={tooltip}
                onClick={() => onSelectMonth(item.month)}
                onMouseEnter={handleMouse(tooltip)}
                onMouseMove={handleMouse(tooltip)}
                onMouseLeave={onHideTooltip}
                onFocus={handleFocus(tooltip)}
                onBlur={onHideTooltip}
                onKeyDown={e => {
                  if (e.key === 'Escape') onHideTooltip()
                }}
                className="group flex h-full min-w-0 flex-1 cursor-pointer flex-col items-center justify-end rounded-sm focus-visible:outline-2 focus-visible:outline-primary"
              >
                <span
                  className={[
                    'block w-full max-w-[24px] rounded-t-[4px] transition-colors duration-150',
                    isSelected
                      ? 'bg-primary'
                      : 'bg-primary/35 group-hover:bg-primary/60 group-focus-visible:bg-primary/60',
                  ].join(' ')}
                  style={{ height: `${barHeight}px` }}
                />
              </button>
            )
          })}
        </div>
        <div className={`mt-1 flex ${dense ? 'gap-0.5' : 'gap-1.5'}`} aria-hidden="true">
          {items.map((item, idx) => {
            const showTick = (items.length - 1 - idx) % axisStep === 0
            return (
              <span
                key={item.month}
                className="min-w-0 flex-1 overflow-visible whitespace-nowrap text-center text-[12px] text-default-500"
              >
                {showTick ? item.axisLabel : ''}
              </span>
            )
          })}
        </div>
      </div>
    </div>
  )
}

interface HorizontalBarDatum {
  key: string
  label: string
  value: number
  pct?: number
  tooltip: string
}

function HorizontalBarChart({
  data,
  scaleMax,
  showPct = false,
  emptyText,
  onShowTooltip,
  onHideTooltip,
}: {
  data: HorizontalBarDatum[]
  scaleMax?: number
  showPct?: boolean
  emptyText: string
  onShowTooltip: (text: string, x: number, y: number) => void
  onHideTooltip: () => void
}) {
  const maxVal = scaleMax ?? data.reduce((m, item) => (item.value > m ? item.value : m), 0)
  if (data.length === 0 || maxVal === 0) {
    return (
      <div className="mt-3 flex h-[140px] items-center justify-center rounded-lg border border-dashed border-default-200 text-[13px] text-default-500">
        {emptyText}
      </div>
    )
  }

  const handleMouse = (item: HorizontalBarDatum) => (e: MouseEvent<HTMLDivElement>) => {
    const x = clampTooltipX(e.clientX + 12)
    const y = Math.max(8, e.clientY - 38)
    onShowTooltip(item.tooltip, x, y)
  }

  const handleFocus = (item: HorizontalBarDatum) => (e: FocusEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = clampTooltipX(rect.left + 12)
    const y = Math.max(8, rect.top - 36)
    onShowTooltip(item.tooltip, x, y)
  }

  return (
    <div className="mt-3 space-y-0.5" role="list">
      {data.map(item => {
        const widthPct = maxVal > 0 ? Math.min(100, (item.value / maxVal) * 100) : 0
        return (
          <div
            key={item.key}
            role="listitem"
            tabIndex={0}
            aria-label={item.tooltip}
            onMouseEnter={handleMouse(item)}
            onMouseMove={handleMouse(item)}
            onMouseLeave={onHideTooltip}
            onFocus={handleFocus(item)}
            onBlur={onHideTooltip}
            onKeyDown={e => {
              if (e.key === 'Escape') onHideTooltip()
            }}
            className="group grid min-h-[32px] grid-cols-[minmax(0,116px)_minmax(0,1fr)_auto] items-center gap-3 rounded-sm focus-visible:outline-2 focus-visible:outline-primary"
          >
            <span className="truncate text-[14px] text-foreground" title={item.label}>
              {item.label}
            </span>
            <div className="h-3 overflow-hidden rounded-[3px] bg-content2">
              <div
                className="h-full rounded-r-[4px] bg-primary transition-[filter] duration-150 group-hover:brightness-115 group-focus-visible:brightness-115"
                style={{ width: `${widthPct}%` }}
              />
            </div>
            <span className="min-w-[48px] whitespace-nowrap text-right text-[14px] text-foreground tabular-nums">
              {fmt(item.value)}
              {showPct && item.pct !== undefined && (
                <em className="ml-1.5 not-italic text-[12px] text-default-500">
                  {item.pct}%
                </em>
              )}
            </span>
          </div>
        )
      })}
    </div>
  )
}

function ChevronLeftIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M10 3.5L5.5 8L10 12.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function ChevronRightIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M6 3.5L10.5 8L6 12.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function mapMonthlyMetric(
  monthly: MonthlyUsageDatum[],
  pick: (row: MonthlyUsageDatum) => number | null,
): MonthlyBarItem[] {
  return monthly.map(row => ({
    month: row.month,
    axisLabel: row.label,
    fullLabel: row.fullLabel,
    value: pick(row),
  }))
}

export default function AdminUsagePage() {
  const [selection, setSelection] = useState<UsageSelection | null>(null)
  const [tooltip, setTooltip] = useState<TooltipState | null>(null)

  useEffect(() => {
    const syncFromLocation = () => {
      setSelection(parseUsageSelectionFromSearch(window.location.search))
    }
    syncFromLocation()
    window.addEventListener('popstate', syncFromLocation)
    return () => window.removeEventListener('popstate', syncFromLocation)
  }, [])

  const applySelection = useCallback((next: UsageSelection) => {
    setSelection(next)
    if (typeof window !== 'undefined') {
      const nextUrl = `${window.location.pathname}${buildUsageSearchQuery(next)}${window.location.hash}`
      window.history.replaceState(null, '', nextUrl)
    }
  }, [])

  const platformQuery = selection?.platform ? `&platform=${encodeURIComponent(selection.platform)}` : ''
  const apiUrl = selection === null
    ? null
    : selection.mode === 'month'
      ? `/api/admin/usage?month=${encodeURIComponent(selection.month)}${platformQuery}`
      : `/api/admin/usage?days=${selection.days}${platformQuery}`

  const { data, error, isLoading, mutate } = useAPI<AdminUsageResponse>(
    apiUrl,
    {
      keepPreviousData: true,
      refreshInterval: AUTO_REFRESH_INTERVAL_MS,
      revalidateOnFocus: true,
    },
  )

  const showTooltip = useCallback((text: string, x: number, y: number) => {
    setTooltip({ text, x, y })
  }, [])

  const hideTooltip = useCallback(() => {
    setTooltip(null)
  }, [])

  const handleSelectDays = useCallback((days: UsageRangeDays) => {
    const platform = selection?.platform
    applySelection(platform ? { mode: 'days', days, platform } : { mode: 'days', days })
  }, [applySelection, selection?.platform])

  const handleSelectMonthMode = useCallback(() => {
    const currentMonth = data?.availableMonths?.last
      ?? data?.todayDateKey.slice(0, 7)
      ?? currentShanghaiMonthKey()
    const platform = selection?.platform
    applySelection(platform ? { mode: 'month', month: currentMonth, platform } : { mode: 'month', month: currentMonth })
  }, [applySelection, data, selection?.platform])

  const handleSelectMonth = useCallback((month: string) => {
    const platform = selection?.platform
    applySelection(platform ? { mode: 'month', month, platform } : { mode: 'month', month })
  }, [applySelection, selection?.platform])

  const handleSelectPlatform = useCallback((platform: AppPlatformId | null) => {
    if (!selection) return
    if (selection.mode === 'month') {
      applySelection(platform ? { mode: 'month', month: selection.month, platform } : { mode: 'month', month: selection.month })
    } else {
      applySelection(platform ? { mode: 'days', days: selection.days, platform } : { mode: 'days', days: selection.days })
    }
  }, [applySelection, selection])

  if (!selection || (isLoading && !data)) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Spinner size="lg" label="加载使用统计…" />
      </div>
    )
  }

  if (error && !data) {
    return (
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <h1 className="text-[28px] font-bold leading-[1.25] text-foreground">使用统计</h1>
        <div
          role="alert"
          className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-danger-200 bg-content1 p-5"
        >
          <div>
            <p className="font-semibold text-foreground">加载失败</p>
            <p className="mt-1 text-sm text-default-500">
              {error.message || '无法获取使用统计数据，请稍后重试。'}
            </p>
          </div>
          <Button size="sm" color="primary" variant="flat" onPress={() => void mutate()}>
            重试
          </Button>
        </div>
      </main>
    )
  }

  if (!data) {
    return null
  }

  const { kpis, findings, monthly, users, downloads, views, availableMonths, comparisonTarget } = data
  const isFiltered = data.platform !== null
  const updatedAtLabel = formatUpdatedAtZh(data.generatedAt)
  const usageSince = formatCountingSince(kpis.usageCountingSince)
  const clientSince = formatCountingSince(users.clientCountingSince)
  const downloadsSince = formatCountingSince(kpis.downloadsCountingSince)
  const viewsSince = formatCountingSince(kpis.viewsCountingSince)
  const cdnSince = formatCountingSince(downloads.cdnCountingSince)

  const activeDelta = formatPrevComparison(kpis.activeUsers, kpis.prevActiveUsers, comparisonTarget)
  const downloadsDelta = formatPrevComparison(kpis.downloadsTotal, kpis.prevDownloadsTotal, comparisonTarget)
  const viewsDelta = formatPrevComparison(kpis.pageViews, kpis.prevPageViews, comparisonTarget)

  const selectedPlatform: AppPlatformId | null = selection.platform ?? null
  const isMonthMode = selection.mode === 'month'
  const selectedMonth = selection.mode === 'month' ? selection.month : availableMonths.last
  const canGoPrevMonth = isMonthMode && selectedMonth > availableMonths.first
  const canGoNextMonth = isMonthMode && selectedMonth < availableMonths.last

  const findingsHeading = data.month
    ? `${formatShortMonthZh(data.month)}的变化`
    : `这 ${data.days ?? 7} 天的变化`
  const activeDaysHeading = data.month
    ? `${formatShortMonthZh(data.month)}里用了几天`
    : `${data.days ?? 7} 天里用了几天`

  const dailyActiveBars: VerticalBarDatum[] = users.dailyActive.map(item => ({
    key: item.dateKey,
    axisLabel: item.label,
    value: item.count,
    tooltip: `${item.label}　${fmt(item.count)} 人`,
  }))

  const dailyWordsBars: VerticalBarDatum[] = users.dailyWords.map(item => ({
    key: item.dateKey,
    axisLabel: item.label,
    value: item.count,
    tooltip: `${item.label}　${fmt(item.count)} 词`,
  }))

  const activeDaysBars: VerticalBarDatum[] = users.activeDaysBuckets.map(item => ({
    key: item.label,
    axisLabel: formatActiveDaysAxisLabel(item.label),
    value: item.count,
    tooltip: `${item.label}　${fmt(item.count)} 人`,
  }))

  const funnelRows: HorizontalBarDatum[] = users.funnel.map(item => ({
    key: item.key,
    label: item.label,
    value: item.count,
    pct: item.pct,
    tooltip: `${item.label}　${fmt(item.count)} 人（${item.pct}%）`,
  }))

  const versionUsageRows: HorizontalBarDatum[] = users.byVersion.map(item => ({
    key: item.version,
    label: item.label,
    value: item.activeUsers,
    tooltip: `${item.label}　${fmt(item.activeUsers)} 人`,
  }))

  const dailyCdnBars: VerticalBarDatum[] = downloads.dailyCdnDownloads.map(item => ({
    key: item.dateKey,
    axisLabel: item.label,
    value: item.total,
    tooltip: `${item.label}　${fmt(item.total)} 次（网页 ${fmt(item.web)} 次，应用内 ${fmt(item.app)} 次）`,
  }))

  const platformRows: HorizontalBarDatum[] = downloads.githubByPlatform.map(item => ({
    key: item.platform,
    label: item.label,
    value: item.count,
    tooltip: `${item.label}　${fmt(item.count)} 次`,
  }))

  const dailyViewBars: VerticalBarDatum[] = views.dailyViews.map(item => ({
    key: item.dateKey,
    axisLabel: item.label,
    value: item.views,
    tooltip: `${item.label}　${fmt(item.views)} 次（${fmt(item.visitors)} 位访客）`,
  }))

  const pageRows: HorizontalBarDatum[] = views.pages.map(item => ({
    key: item.route,
    label: item.label,
    value: item.views,
    tooltip: `${item.label}　${fmt(item.views)} 次`,
  }))

  const filteredActiveMeta = [
    kpis.wordCommits > 0 ? `共上屏 ${fmt(kpis.wordCommits)} 词` : null,
    activeDelta,
  ].filter(Boolean).join('，')

  return (
    <main className="mx-auto max-w-7xl px-4 py-6 text-[14px] leading-[1.6] tabular-nums sm:px-6 sm:py-8 lg:px-8">
      {/* Header + range & platform selectors */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="text-[28px] font-bold leading-[1.25] text-foreground">使用统计</h1>
          {updatedAtLabel && (
            <span className="text-[12px] text-default-500">{updatedAtLabel}</span>
          )}
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="系统筛选"
            className="inline-flex max-w-full overflow-x-auto rounded-[10px] bg-content2 p-[3px]"
          >
            {PLATFORM_OPTIONS.map(option => {
              const active = selectedPlatform === option.platform
              return (
                <button
                  key={option.platform ?? 'all'}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleSelectPlatform(option.platform)}
                  className={[
                    'min-h-[32px] shrink-0 cursor-pointer whitespace-nowrap rounded-[8px] px-2 text-[12px] transition-colors sm:px-3 sm:text-[13px]',
                    active
                      ? 'bg-content1 font-semibold text-foreground shadow-xs'
                      : 'text-default-500 hover:text-foreground',
                  ].join(' ')}
                >
                  {option.label}
                </button>
              )
            })}
          </div>

          <div
            role="group"
            aria-label="时间范围"
            className="inline-flex max-w-full overflow-x-auto rounded-[10px] bg-content2 p-[3px]"
          >
            {RANGE_OPTIONS.map(option => {
              const active = selection.mode === 'days' && selection.days === option.days
              return (
                <button
                  key={option.days}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleSelectDays(option.days)}
                  className={[
                    'min-h-[32px] shrink-0 cursor-pointer whitespace-nowrap rounded-[8px] px-2 text-[12px] transition-colors sm:px-3 sm:text-[13px]',
                    active
                      ? 'bg-content1 font-semibold text-foreground shadow-xs'
                      : 'text-default-500 hover:text-foreground',
                  ].join(' ')}
                >
                  {option.label}
                </button>
              )
            })}
            <button
              type="button"
              aria-pressed={isMonthMode}
              onClick={handleSelectMonthMode}
              className={[
                'min-h-[32px] shrink-0 cursor-pointer whitespace-nowrap rounded-[8px] px-2.5 text-[13px] transition-colors sm:px-3',
                isMonthMode
                  ? 'bg-content1 font-semibold text-foreground shadow-xs'
                  : 'text-default-500 hover:text-foreground',
              ].join(' ')}
            >
              按月
            </button>
          </div>

          {isMonthMode && (
            <div
              role="group"
              aria-label="选择月份"
              className="inline-flex items-center rounded-[10px] bg-content2 p-[3px]"
            >
              <button
                type="button"
                aria-label="上个月"
                disabled={!canGoPrevMonth}
                onClick={() => {
                  if (canGoPrevMonth) handleSelectMonth(shiftMonthKeyClient(selectedMonth, -1))
                }}
                className="inline-flex min-h-[32px] min-w-[32px] cursor-pointer items-center justify-center rounded-[8px] text-foreground transition-colors hover:bg-content1 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent"
              >
                <ChevronLeftIcon />
              </button>
              <span className="min-w-[88px] whitespace-nowrap px-1.5 text-center text-[13px] font-medium text-foreground">
                {formatYearMonthZh(selectedMonth)}
              </span>
              <button
                type="button"
                aria-label="下个月"
                disabled={!canGoNextMonth}
                onClick={() => {
                  if (canGoNextMonth) handleSelectMonth(shiftMonthKeyClient(selectedMonth, 1))
                }}
                className="inline-flex min-h-[32px] min-w-[32px] cursor-pointer items-center justify-center rounded-[8px] text-foreground transition-colors hover:bg-content1 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent"
              >
                <ChevronRightIcon />
              </button>
            </div>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-danger-200 bg-content1 px-4 py-3 text-[13px] text-danger"
        >
          <span>刷新数据失败：{error.message}</span>
          <Button size="sm" variant="flat" color="danger" onPress={() => void mutate()}>
            重试
          </Button>
        </div>
      )}

      {/* KPI cards */}
      <section
        aria-label="核心指标"
        className={
          isFiltered
            ? 'mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4'
            : 'mt-5 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4'
        }
      >
        <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
          <div className="text-[13px] text-default-500">在用的用户</div>
          {isFiltered && !kpis.hasUsageData ? (
            <div className="mt-2 text-[14px] text-default-500">还没有数据</div>
          ) : (
            <>
              <div className="my-1 text-[30px] font-semibold leading-[1.2] text-foreground [font-variant-numeric:proportional-nums] sm:text-[32px]">
                {fmt(kpis.activeUsers)}
                <small className="ml-1 text-[15px] font-medium text-default-500">人</small>
              </div>
              {isFiltered ? (
                filteredActiveMeta && (
                  <div className="text-balance text-[13px] text-default-500">{filteredActiveMeta}</div>
                )
              ) : (
                <div className="text-balance text-[13px] text-default-500">
                  占注册账号 {kpis.activeUserSharePct}%
                  {activeDelta ? `，${activeDelta}` : ''}
                </div>
              )}
              {usageSince && (
                <div className="mt-0.5 text-[12px] text-default-500">{usageSince}</div>
              )}
            </>
          )}
        </div>

        <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
          <div className="text-[13px] text-default-500">付费用户</div>
          {isFiltered && (!kpis.hasUsageData || kpis.paidSharePct === null) ? (
            <div className="mt-2 text-[14px] text-default-500">还没有数据</div>
          ) : (
            <>
              <div className="my-1 text-[30px] font-semibold leading-[1.2] text-foreground [font-variant-numeric:proportional-nums] sm:text-[32px]">
                {fmt(kpis.paidUsers)}
                <small className="ml-1 text-[15px] font-medium text-default-500">人</small>
              </div>
              <div className="text-balance text-[13px] text-default-500">
                {isFiltered
                  ? `占这些人 ${kpis.paidSharePct}%`
                  : `付费比例 ${kpis.paidSharePct ?? 0}%，试用过 ${fmt(kpis.trialUsers)} 人`}
              </div>
            </>
          )}
        </div>

        <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
          <div className="text-[13px] text-default-500">App 下载</div>
          {isFiltered && !kpis.hasDownloadsData ? (
            <div className="mt-2 text-[14px] text-default-500">还没有数据</div>
          ) : (
            <>
              <div className="my-1 text-[30px] font-semibold leading-[1.2] text-foreground [font-variant-numeric:proportional-nums] sm:text-[32px]">
                {fmt(kpis.downloadsTotal)}
                <small className="ml-1 text-[15px] font-medium text-default-500">次</small>
              </div>
              <div className="text-balance text-[13px] text-default-500">
                CDN {fmt(kpis.cdnDownloads)} 次，
                <span className="whitespace-nowrap">GitHub {formatGithubDeltaLabel(kpis.githubDownloadsDelta)}</span>
                {downloadsDelta ? `，${downloadsDelta}` : ''}
              </div>
              {downloadsSince && (
                <div className="mt-0.5 text-[12px] text-default-500">{downloadsSince}</div>
              )}
            </>
          )}
        </div>

        {!isFiltered && (
          <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
            <div className="text-[13px] text-default-500">网站访问</div>
            <div className="my-1 text-[30px] font-semibold leading-[1.2] text-foreground [font-variant-numeric:proportional-nums] sm:text-[32px]">
              {fmt(kpis.pageViews)}
              <small className="ml-1 text-[15px] font-medium text-default-500">次</small>
            </div>
            <div className="text-balance text-[13px] text-default-500">
              平均每天 {fmt(kpis.avgDailyVisitors)} 位访客
              {viewsDelta ? `，${viewsDelta}` : ''}
            </div>
            {viewsSince && (
              <div className="mt-0.5 text-[12px] text-default-500">{viewsSince}</div>
            )}
          </div>
        )}
      </section>

      {/* Monthly overview section (only in 按月 mode) */}
      {isMonthMode && monthly && monthly.length > 0 && (
        <section aria-labelledby="monthly-heading">
          <h2 id="monthly-heading" className="mb-3 mt-8 text-[19px] font-semibold leading-[1.3] text-foreground">
            每月
          </h2>
          <div
            className={
              isFiltered
                ? 'grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4'
                : 'grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4'
            }
          >
            <MonthlyMiniBarChart
              title="在用的用户"
              unit="人"
              items={mapMonthlyMetric(monthly, row => row.activeUsers)}
              selectedMonth={selectedMonth}
              emptyText={isFiltered ? '还没有数据' : '暂无记录'}
              onSelectMonth={handleSelectMonth}
              onShowTooltip={showTooltip}
              onHideTooltip={hideTooltip}
            />
            <MonthlyMiniBarChart
              title="上屏的词数"
              unit="词"
              items={mapMonthlyMetric(monthly, row => row.wordCommits)}
              selectedMonth={selectedMonth}
              emptyText={isFiltered ? '还没有数据' : '暂无记录'}
              onSelectMonth={handleSelectMonth}
              onShowTooltip={showTooltip}
              onHideTooltip={hideTooltip}
            />
            <MonthlyMiniBarChart
              title="App 下载"
              unit="次"
              items={mapMonthlyMetric(monthly, row => row.downloads)}
              selectedMonth={selectedMonth}
              emptyText={isFiltered ? '还没有数据' : '暂无记录'}
              onSelectMonth={handleSelectMonth}
              onShowTooltip={showTooltip}
              onHideTooltip={hideTooltip}
            />
            {!isFiltered && (
              <MonthlyMiniBarChart
                title="网站访问"
                unit="次"
                items={mapMonthlyMetric(monthly, row => row.pageViews)}
                selectedMonth={selectedMonth}
                onSelectMonth={handleSelectMonth}
                onShowTooltip={showTooltip}
                onHideTooltip={hideTooltip}
              />
            )}
          </div>
        </section>
      )}

      {/* Findings */}
      {findings.length > 0 && (
        <section aria-labelledby="findings-heading">
          <h2 id="findings-heading" className="mb-3 mt-8 text-[19px] font-semibold leading-[1.3] text-foreground">
            {findingsHeading}
          </h2>
          <div className="rounded-xl border border-default-200 bg-content1 p-4">
            <ul className="m-0 list-none divide-y divide-default-200 p-0">
              {findings.map(item => (
                <li
                  key={item.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0"
                >
                  <span className="text-foreground">
                    <strong className="font-semibold">{item.headline}</strong>
                    {item.detail}
                  </span>
                  <a
                    href={item.href}
                    className="whitespace-nowrap text-[13px] text-primary no-underline hover:underline underline-offset-4"
                  >
                    {item.linkLabel}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {/* Users section */}
      <section aria-labelledby="u">
        <h2 id="u" className="mb-3 mt-8 scroll-mt-20 text-[19px] font-semibold leading-[1.3] text-foreground">
          用户
        </h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-[14px] font-semibold text-foreground">每天在用的人数</h3>
              {usageSince && <span className="text-[12px] text-default-500">{usageSince}</span>}
            </div>
            <VerticalBarChart
              data={dailyActiveBars}
              showAllValues={data.days === 7 || dailyActiveBars.length <= 7}
              emptyText={isFiltered ? '还没有数据' : '暂无使用记录'}
              onShowTooltip={showTooltip}
              onHideTooltip={hideTooltip}
            />
          </div>

          <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-[14px] font-semibold text-foreground">每天上屏的词数</h3>
              {usageSince && <span className="text-[12px] text-default-500">{usageSince}</span>}
            </div>
            <VerticalBarChart
              data={dailyWordsBars}
              showAllValues={false}
              emptyText={isFiltered ? '还没有数据' : '暂无上屏记录'}
              onShowTooltip={showTooltip}
              onHideTooltip={hideTooltip}
            />
          </div>

          {!isFiltered && (
            <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-foreground">从注册到付费</h3>
                {usageSince && <span className="text-[12px] text-default-500">{usageSince}</span>}
              </div>
              <HorizontalBarChart
                data={funnelRows}
                scaleMax={users.funnel[0]?.count ?? 0}
                showPct
                emptyText="暂无账号记录"
                onShowTooltip={showTooltip}
                onHideTooltip={hideTooltip}
              />
            </div>
          )}

          <div
            className={[
              'min-w-0 rounded-xl border border-default-200 bg-content1 p-4',
              isFiltered ? 'md:col-span-2' : '',
            ].join(' ')}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-[14px] font-semibold text-foreground">{activeDaysHeading}</h3>
              {usageSince && <span className="text-[12px] text-default-500">{usageSince}</span>}
            </div>
            <VerticalBarChart
              data={activeDaysBars}
              showAllValues
              axisStep={1}
              emptyText={isFiltered ? '还没有数据' : '暂无使用记录'}
              onShowTooltip={showTooltip}
              onHideTooltip={hideTooltip}
            />
          </div>

          {!isFiltered && (
            <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-foreground">各系统使用情况</h3>
                {clientSince && <span className="text-[12px] text-default-500">{clientSince}</span>}
              </div>
              {users.byPlatform.length === 0 ? (
                <div className="mt-3 flex h-[140px] items-center justify-center rounded-lg border border-dashed border-default-200 text-[13px] text-default-500">
                  还没有数据
                </div>
              ) : (
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full border-collapse text-[14px]">
                    <thead>
                      <tr>
                        <th className="py-2 pl-0 pr-2 text-left text-[13px] font-medium text-default-500">系统</th>
                        <th className="py-2 pl-2 text-right text-[13px] font-medium text-default-500">在用的人</th>
                        <th className="py-2 pl-3 text-right text-[13px] font-medium text-default-500">上屏的词数</th>
                        <th className="py-2 pl-3 text-right text-[13px] font-medium text-default-500">每人每天</th>
                        <th className="py-2 pl-3 text-right text-[13px] font-medium text-default-500">AI 采用</th>
                      </tr>
                    </thead>
                    <tbody>
                      {users.byPlatform.map(row => {
                        const clickable = row.platform !== 'unknown'
                        return (
                          <tr
                            key={row.platform}
                            tabIndex={clickable ? 0 : undefined}
                            role={clickable ? 'button' : undefined}
                            aria-label={clickable ? `筛选查看 ${row.label}` : undefined}
                            onClick={clickable ? () => handleSelectPlatform(row.platform as AppPlatformId) : undefined}
                            onKeyDown={clickable
                              ? e => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault()
                                    handleSelectPlatform(row.platform as AppPlatformId)
                                  }
                                }
                              : undefined}
                            className={[
                              'border-t border-default-200',
                              clickable
                                ? 'cursor-pointer transition-colors hover:bg-content2/60 focus-visible:outline-2 focus-visible:outline-primary'
                                : '',
                            ].join(' ')}
                          >
                            <td className="whitespace-nowrap py-2 pl-0 pr-2 text-left text-foreground">{row.label}</td>
                            <td className="whitespace-nowrap py-2 pl-2 text-right text-foreground tabular-nums">{fmt(row.activeUsers)}</td>
                            <td className="whitespace-nowrap py-2 pl-3 text-right text-foreground tabular-nums">{fmt(row.wordCommits)}</td>
                            <td className="whitespace-nowrap py-2 pl-3 text-right text-foreground tabular-nums">{fmt(row.wordsPerPersonDay)}</td>
                            <td className="whitespace-nowrap py-2 pl-3 text-right text-foreground tabular-nums">
                              {row.aiAdoptionPct === null ? '—' : `${row.aiAdoptionPct}%`}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {!isFiltered && (
            <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-foreground">各版本在用的人</h3>
                {clientSince && <span className="text-[12px] text-default-500">{clientSince}</span>}
              </div>
              <HorizontalBarChart
                data={versionUsageRows}
                emptyText="还没有数据"
                onShowTooltip={showTooltip}
                onHideTooltip={hideTooltip}
              />
            </div>
          )}
        </div>
      </section>

      {/* App Downloads section */}
      <section aria-labelledby="d">
        <h2 id="d" className="mb-3 mt-8 scroll-mt-20 text-[19px] font-semibold leading-[1.3] text-foreground">
          App 下载
        </h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4 md:col-span-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-[14px] font-semibold text-foreground">每天下载次数，CDN</h3>
              {cdnSince && <span className="text-[12px] text-default-500">{cdnSince}</span>}
            </div>
            <VerticalBarChart
              data={dailyCdnBars}
              showAllValues={data.days === 7 || dailyCdnBars.length <= 7}
              emptyText={isFiltered ? '还没有数据' : '暂无 CDN 下载记录'}
              onShowTooltip={showTooltip}
              onHideTooltip={hideTooltip}
            />
          </div>

          {!isFiltered && (
            <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-foreground">各系统，GitHub 累计</h3>
                <span className="text-[12px] text-default-500">
                  {downloads.githubSnapshotDateKey
                    ? `截至 ${formatMonthDay(downloads.githubSnapshotDateKey)}`
                    : '尚未同步'}
                </span>
              </div>
              <HorizontalBarChart
                data={platformRows}
                emptyText="暂无 GitHub 下载记录"
                onShowTooltip={showTooltip}
                onHideTooltip={hideTooltip}
              />
            </div>
          )}

          <div
            className={[
              'min-w-0 rounded-xl border border-default-200 bg-content1 p-4',
              isFiltered ? 'md:col-span-2' : '',
            ].join(' ')}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-[14px] font-semibold text-foreground">各版本</h3>
              <span className="text-[12px] text-default-500">
                {[
                  downloads.githubSnapshotDateKey
                    ? `GitHub 截至 ${formatMonthDay(downloads.githubSnapshotDateKey)}`
                    : null,
                  cdnSince ? `CDN ${cdnSince}` : null,
                ].filter(Boolean).join(' · ')}
              </span>
            </div>
            {downloads.versions.length === 0 ? (
              <div className="mt-3 flex h-[140px] items-center justify-center rounded-lg border border-dashed border-default-200 text-[13px] text-default-500">
                {isFiltered ? '还没有数据' : '暂无版本下载记录'}
              </div>
            ) : (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full border-collapse text-[14px]">
                  <thead>
                    <tr>
                      <th className="py-2 pl-0 pr-2 text-left text-[13px] font-medium text-default-500">版本</th>
                      <th className="py-2 pl-2 text-right text-[13px] font-medium text-default-500">发布</th>
                      <th className="py-2 pl-3 text-right text-[13px] font-medium text-default-500">GitHub</th>
                      <th className="py-2 pl-3 text-right text-[13px] font-medium text-default-500">CDN</th>
                    </tr>
                  </thead>
                  <tbody>
                    {downloads.versions.map(row => (
                      <tr key={row.version} className="border-t border-default-200">
                        <td className="whitespace-nowrap py-2 pl-0 pr-2 text-left text-foreground">{row.version}</td>
                        <td className="whitespace-nowrap py-2 pl-2 text-right text-default-500">{row.publishedLabel}</td>
                        <td className="whitespace-nowrap py-2 pl-3 text-right text-foreground tabular-nums">{fmt(row.github)}</td>
                        <td
                          className="whitespace-nowrap py-2 pl-3 text-right text-foreground tabular-nums"
                          title={row.cdn > 0 ? `网页 ${fmt(row.cdnWeb)} 次，应用内 ${fmt(row.cdnApp)} 次` : undefined}
                        >
                          {fmt(row.cdn)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Website Visits section (unfiltered only) */}
      {!isFiltered && (
        <section aria-labelledby="v">
          <h2 id="v" className="mb-3 mt-8 scroll-mt-20 text-[19px] font-semibold leading-[1.3] text-foreground">
            网站访问
          </h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-foreground">每天访问次数</h3>
                {viewsSince && <span className="text-[12px] text-default-500">{viewsSince}</span>}
              </div>
              <VerticalBarChart
                data={dailyViewBars}
                showAllValues={data.days === 7 || dailyViewBars.length <= 7}
                emptyText="暂无访问记录"
                onShowTooltip={showTooltip}
                onHideTooltip={hideTooltip}
              />
            </div>

            <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-foreground">各页面</h3>
                {viewsSince && <span className="text-[12px] text-default-500">{viewsSince}</span>}
              </div>
              <HorizontalBarChart
                data={pageRows}
                emptyText="暂无页面访问记录"
                onShowTooltip={showTooltip}
                onHideTooltip={hideTooltip}
              />
            </div>
          </div>
        </section>
      )}

      {tooltip && (
        <div
          role="tooltip"
          className="pointer-events-none fixed z-50 max-w-[calc(100vw-24px)] truncate whitespace-nowrap rounded-lg bg-[#101828] px-2.5 py-1.5 text-[12px] leading-[18px] text-white shadow-md"
          style={{ left: `${tooltip.x}px`, top: `${tooltip.y}px` }}
        >
          {tooltip.text}
        </div>
      )}
    </main>
  )
}
