'use client'

import { useState, useCallback, type FocusEvent, type MouseEvent } from 'react'
import { Button, Spinner } from '@/lib/heroui-compat'
import { useAPI } from '@/lib/hooks/useSWR'
import type { AdminUsageResponse, UsageRangeDays } from '@/lib/services/usageStats'
import {
  computeVerticalAxisStep,
  formatActiveDaysAxisLabel,
  formatGithubDeltaLabel,
} from './chartHelpers'

const RANGE_OPTIONS: ReadonlyArray<{ days: UsageRangeDays; label: string }> = [
  { days: 7, label: '近 7 天' },
  { days: 30, label: '近 30 天' },
  { days: 90, label: '近 90 天' },
]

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

function formatPrevComparison(current: number, prev: number | null): string | null {
  if (prev === null) return null
  if (prev === 0) return current > 0 ? '上期为 0' : '与上期持平'
  const pct = Math.round(((current - prev) / prev) * 100)
  if (pct === 0) return '与上期持平'
  return pct > 0 ? `较上期 +${pct}%` : `较上期 ${pct}%`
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
    const x = Math.min(e.clientX + 12, Math.max(12, window.innerWidth - 220))
    const y = Math.max(8, e.clientY - 38)
    onShowTooltip(item.tooltip, x, y)
  }

  const handleFocus = (item: VerticalBarDatum) => (e: FocusEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - 220))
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
          const showLabel = showAllValues || isPeak || isLast
          const barHeight = item.value > 0 ? Math.max(2, Math.round((item.value / maxVal) * 124)) : 0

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
              <span className="mb-0.5 min-h-[18px] whitespace-nowrap text-[12px] leading-[18px] text-foreground">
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
          return (
            <span
              key={item.key}
              className="min-w-0 flex-1 overflow-visible whitespace-nowrap text-center text-[12px] text-default-500"
            >
              {showTick ? item.axisLabel : ''}
            </span>
          )
        })}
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
    const x = Math.min(e.clientX + 12, Math.max(12, window.innerWidth - 220))
    const y = Math.max(8, e.clientY - 38)
    onShowTooltip(item.tooltip, x, y)
  }

  const handleFocus = (item: HorizontalBarDatum) => (e: FocusEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = Math.min(Math.max(8, rect.left + 12), Math.max(8, window.innerWidth - 220))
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

export default function AdminUsagePage() {
  const [days, setDays] = useState<UsageRangeDays>(7)
  const [tooltip, setTooltip] = useState<TooltipState | null>(null)
  const { data, error, isLoading, mutate } = useAPI<AdminUsageResponse>(
    `/api/admin/usage?days=${days}`,
    { keepPreviousData: true },
  )

  const showTooltip = useCallback((text: string, x: number, y: number) => {
    setTooltip({ text, x, y })
  }, [])

  const hideTooltip = useCallback(() => {
    setTooltip(null)
  }, [])

  if (isLoading && !data) {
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

  const { kpis, findings, users, downloads, views } = data
  const usageSince = formatCountingSince(kpis.usageCountingSince)
  const downloadsSince = formatCountingSince(kpis.downloadsCountingSince)
  const viewsSince = formatCountingSince(kpis.viewsCountingSince)
  const cdnSince = formatCountingSince(downloads.cdnCountingSince)

  const activeDelta = formatPrevComparison(kpis.activeUsers, kpis.prevActiveUsers)
  const downloadsDelta = formatPrevComparison(kpis.downloadsTotal, kpis.prevDownloadsTotal)
  const viewsDelta = formatPrevComparison(kpis.pageViews, kpis.prevPageViews)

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

  return (
    <main className="mx-auto max-w-7xl px-4 py-6 text-[14px] leading-[1.6] tabular-nums sm:px-6 sm:py-8 lg:px-8">
      {/* Header + range selector */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[28px] font-bold leading-[1.25] text-foreground">使用统计</h1>
        <div
          role="group"
          aria-label="时间范围"
          className="inline-flex rounded-[10px] bg-content2 p-[3px]"
        >
          {RANGE_OPTIONS.map(option => {
            const active = days === option.days
            return (
              <button
                key={option.days}
                type="button"
                aria-pressed={active}
                onClick={() => setDays(option.days)}
                className={[
                  'min-h-[32px] cursor-pointer rounded-[8px] px-3.5 text-[13px] transition-colors',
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

      {/* 4 KPI cards */}
      <section aria-label="核心指标" className="mt-5 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
          <div className="text-[13px] text-default-500">在用的用户</div>
          <div className="my-1 text-[30px] font-semibold leading-[1.2] text-foreground [font-variant-numeric:proportional-nums] sm:text-[32px]">
            {fmt(kpis.activeUsers)}
            <small className="ml-1 text-[15px] font-medium text-default-500">人</small>
          </div>
          <div className="text-balance text-[13px] text-default-500">
            占注册账号 {kpis.activeUserSharePct}%
            {activeDelta ? `，${activeDelta}` : ''}
          </div>
          {usageSince && (
            <div className="mt-0.5 text-[12px] text-default-500">{usageSince}</div>
          )}
        </div>

        <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
          <div className="text-[13px] text-default-500">付费用户</div>
          <div className="my-1 text-[30px] font-semibold leading-[1.2] text-foreground [font-variant-numeric:proportional-nums] sm:text-[32px]">
            {fmt(kpis.paidUsers)}
            <small className="ml-1 text-[15px] font-medium text-default-500">人</small>
          </div>
          <div className="text-balance text-[13px] text-default-500">
            付费比例 {kpis.paidSharePct}%，试用过 {fmt(kpis.trialUsers)} 人
          </div>
        </div>

        <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
          <div className="text-[13px] text-default-500">App 下载</div>
          <div className="my-1 text-[30px] font-semibold leading-[1.2] text-foreground [font-variant-numeric:proportional-nums] sm:text-[32px]">
            {fmt(kpis.downloadsTotal)}
            <small className="ml-1 text-[15px] font-medium text-default-500">次</small>
          </div>
          <div className="text-balance text-[13px] text-default-500">
            CDN {fmt(kpis.cdnDownloads)} 次，GitHub {formatGithubDeltaLabel(kpis.githubDownloadsDelta)}
            {downloadsDelta ? `，${downloadsDelta}` : ''}
          </div>
          {downloadsSince && (
            <div className="mt-0.5 text-[12px] text-default-500">{downloadsSince}</div>
          )}
        </div>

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
      </section>

      {/* Findings */}
      {findings.length > 0 && (
        <section aria-labelledby="findings-heading">
          <h2 id="findings-heading" className="mb-3 mt-8 text-[19px] font-semibold leading-[1.3] text-foreground">
            这 {days} 天的变化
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
              showAllValues={days === 7}
              emptyText="暂无使用记录"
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
              emptyText="暂无上屏记录"
              onShowTooltip={showTooltip}
              onHideTooltip={hideTooltip}
            />
          </div>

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

          <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-[14px] font-semibold text-foreground">{days} 天里用了几天</h3>
              {usageSince && <span className="text-[12px] text-default-500">{usageSince}</span>}
            </div>
            <VerticalBarChart
              data={activeDaysBars}
              showAllValues
              axisStep={1}
              emptyText="暂无使用记录"
              onShowTooltip={showTooltip}
              onHideTooltip={hideTooltip}
            />
          </div>
        </div>
      </section>

      {/* App Downloads section */}
      <section aria-labelledby="d">
        <h2 id="d" className="mb-3 mt-8 scroll-mt-20 text-[19px] font-semibold leading-[1.3] text-foreground">
          App 下载
        </h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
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

          <div className="min-w-0 rounded-xl border border-default-200 bg-content1 p-4">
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
                暂无版本下载记录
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

      {/* Website Visits section */}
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
              showAllValues={days === 7}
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

      {tooltip && (
        <div
          role="tooltip"
          className="pointer-events-none fixed z-50 whitespace-nowrap rounded-lg bg-[#101828] px-2.5 py-1.5 text-[12px] leading-[18px] text-white shadow-md"
          style={{ left: `${tooltip.x}px`, top: `${tooltip.y}px` }}
        >
          {tooltip.text}
        </div>
      )}
    </main>
  )
}
