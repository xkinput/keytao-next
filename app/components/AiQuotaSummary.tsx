'use client'

import { useState } from 'react'
import { IconChevronDown, IconChevronUp } from '@tabler/icons-react'

export interface AiQuotaUsage {
  limits: {
    dailyPredict: number
    dailyTransform: number
    monthlyPredict: number
    monthlyTransform: number
  }
  remaining: {
    dailyPredict: number
    dailyTransform: number
    monthlyPredict: number
    monthlyTransform: number
  }
  bonus: {
    predict: number
    transform: number
    predictUsed?: number
    transformUsed?: number
    predictTotal?: number
    transformTotal?: number
  }
  resetAt?: string
}

interface AiQuotaSummaryProps {
  status: string
  usage: AiQuotaUsage
  defaultExpanded?: boolean
}

function fmt(n: number) {
  return n.toLocaleString('zh-CN')
}

function DetailRow({
  label,
  totalAvailable,
  planRemaining,
  planLimit,
  planLabel,
  bonusRemaining,
  bonusUsed,
}: {
  label: string
  totalAvailable: number
  planRemaining: number
  planLimit: number
  planLabel: string
  bonusRemaining: number
  bonusUsed: number
}) {
  const effectiveDenominator = planLimit + (bonusUsed > 0 ? bonusRemaining + bonusUsed : bonusRemaining)
  const ratio = effectiveDenominator > 0
    ? Math.min(100, Math.max(0, (totalAvailable / effectiveDenominator) * 100))
    : 0
  const barColor = totalAvailable === 0 ? 'bg-danger' : ratio <= 20 ? 'bg-warning' : 'bg-primary'
  const parts: string[] = []
  if (planLimit > 0) {
    const planUsed = Math.max(0, planLimit - planRemaining)
    parts.push(`${planLabel} 剩 ${fmt(planRemaining)} / ${fmt(planLimit)}${planUsed > 0 ? `（已用 ${fmt(planUsed)}）` : ''}`)
  }
  if (bonusRemaining > 0 || bonusUsed > 0) {
    parts.push(
      bonusUsed > 0
        ? `单次包 剩 ${fmt(bonusRemaining)}（已用 ${fmt(bonusUsed)}）`
        : `单次包 剩 ${fmt(bonusRemaining)}`,
    )
  }

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
        <span className="font-medium text-default-600">{label}</span>
        <span className={`font-mono text-sm font-semibold ${totalAvailable === 0 ? 'text-danger' : 'text-foreground'}`}>
          {fmt(totalAvailable)} 次
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-default-200">
        <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${ratio}%` }} />
      </div>
      {parts.length > 0 && (
        <p className="text-[11px] text-default-400">
          {parts.join('  +  ')}
        </p>
      )}
    </div>
  )
}

export function AiQuotaSummary({ status, usage, defaultExpanded = false }: AiQuotaSummaryProps) {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const isActive = status === 'ACTIVE' || status === 'TRIAL'
  const isTrial = status === 'TRIAL'

  const bonusPredict = usage.bonus.predict ?? 0
  const bonusTransform = usage.bonus.transform ?? 0
  const bonusPredictUsed = usage.bonus.predictUsed ?? 0
  const bonusTransformUsed = usage.bonus.transformUsed ?? 0

  const planDailyPredict = isActive
    ? Math.min(usage.remaining.dailyPredict, usage.remaining.monthlyPredict)
    : 0
  const planDailyTransform = isActive
    ? Math.min(usage.remaining.dailyTransform, usage.remaining.monthlyTransform)
    : 0
  const planTotalPredict = isActive ? usage.remaining.monthlyPredict : 0
  const planTotalTransform = isActive ? usage.remaining.monthlyTransform : 0

  const todayPredict = planDailyPredict + bonusPredict
  const todayTransform = planDailyTransform + bonusTransform
  const totalPredict = planTotalPredict + bonusPredict
  const totalTransform = planTotalTransform + bonusTransform

  const periodLabel = isTrial ? '试用总量' : '本月计划'

  return (
    <div className="@container space-y-3">
      {/* Default compact combined summary */}
      <div className="grid grid-cols-1 gap-3 @md:grid-cols-2">
        <div className="rounded-xl border border-default-200/80 bg-background/60 p-3.5">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold text-default-500">今日可用</span>
            <span className="text-[11px] text-default-400">
              {isActive && (bonusPredict > 0 || bonusTransform > 0)
                ? '含计划今日 + 单次包'
                : isActive
                  ? '今日计划剩余'
                  : '单次包可用'}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="text-[11px] text-default-400">云端联想</div>
              <div className={`font-mono text-lg font-bold ${todayPredict === 0 ? 'text-danger' : 'text-foreground'}`}>
                {fmt(todayPredict)}
                <span className="ml-0.5 text-xs font-normal text-default-400">次</span>
              </div>
            </div>
            <div>
              <div className="text-[11px] text-default-400">润色与翻译</div>
              <div className={`font-mono text-lg font-bold ${todayTransform === 0 ? 'text-danger' : 'text-foreground'}`}>
                {fmt(todayTransform)}
                <span className="ml-0.5 text-xs font-normal text-default-400">次</span>
              </div>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-default-200/80 bg-background/60 p-3.5">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold text-default-500">总量剩余</span>
            <span className="text-[11px] text-default-400">
              {isActive && (bonusPredict > 0 || bonusTransform > 0)
                ? `含${periodLabel} + 单次包`
                : isActive
                  ? `${periodLabel}剩余`
                  : '长期有效'}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="text-[11px] text-default-400">云端联想</div>
              <div className={`font-mono text-lg font-bold ${totalPredict === 0 ? 'text-danger' : 'text-foreground'}`}>
                {fmt(totalPredict)}
                <span className="ml-0.5 text-xs font-normal text-default-400">次</span>
              </div>
            </div>
            <div>
              <div className="text-[11px] text-default-400">润色与翻译</div>
              <div className={`font-mono text-lg font-bold ${totalTransform === 0 ? 'text-danger' : 'text-foreground'}`}>
                {fmt(totalTransform)}
                <span className="ml-0.5 text-xs font-normal text-default-400">次</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Expand/Collapse toggle */}
      <div className="flex items-center justify-end">
        <button
          type="button"
          onClick={() => setExpanded(v => !v)}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-default-500 transition-colors hover:bg-default-100 hover:text-foreground"
        >
          <span>{expanded ? '收起明细' : '查看明细'}</span>
          {expanded ? <IconChevronUp className="h-3.5 w-3.5" /> : <IconChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* Expanded 2-section detail view: 今日可用明细 + 总量剩余明细 */}
      {expanded && (
        <div className="grid grid-cols-1 gap-3 @md:grid-cols-2">
          <div className="space-y-3 rounded-xl border border-default-200/70 bg-background/40 p-4">
            <div className="text-xs font-semibold text-default-600">今日可用明细</div>
            <DetailRow
              label="云端联想"
              totalAvailable={todayPredict}
              planRemaining={planDailyPredict}
              planLimit={isActive ? usage.limits.dailyPredict : 0}
              planLabel="今日计划"
              bonusRemaining={bonusPredict}
              bonusUsed={bonusPredictUsed}
            />
            <DetailRow
              label="润色与翻译"
              totalAvailable={todayTransform}
              planRemaining={planDailyTransform}
              planLimit={isActive ? usage.limits.dailyTransform : 0}
              planLabel="今日计划"
              bonusRemaining={bonusTransform}
              bonusUsed={bonusTransformUsed}
            />
          </div>

          <div className="space-y-3 rounded-xl border border-default-200/70 bg-background/40 p-4">
            <div className="text-xs font-semibold text-default-600">总量剩余明细</div>
            <DetailRow
              label="云端联想"
              totalAvailable={totalPredict}
              planRemaining={planTotalPredict}
              planLimit={isActive ? usage.limits.monthlyPredict : 0}
              planLabel={periodLabel}
              bonusRemaining={bonusPredict}
              bonusUsed={bonusPredictUsed}
            />
            <DetailRow
              label="润色与翻译"
              totalAvailable={totalTransform}
              planRemaining={planTotalTransform}
              planLimit={isActive ? usage.limits.monthlyTransform : 0}
              planLabel={periodLabel}
              bonusRemaining={bonusTransform}
              bonusUsed={bonusTransformUsed}
            />
          </div>
        </div>
      )}
    </div>
  )
}
