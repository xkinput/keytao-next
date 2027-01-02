'use client'

import { Card, CardBody, CardHeader, Chip, Spinner } from '@/lib/heroui-compat'
import { useAPI } from '@/lib/hooks/useSWR'
import { getPhraseTypeLabel, type PhraseType } from '@/lib/constants/phraseTypes'
import BatchStatusSummary from '@/app/components/BatchStatusSummary'
import { summarizeBatchStatuses } from '@/lib/batchPublished'
import type { BatchDisplayStatus } from '@/lib/constants/adminBatchStatus'
import Link from 'next/link'
import { formatCountingSince } from '../usage/chartHelpers'

interface AdoptionSummary {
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
  adoptionRate: number | null
  correctionAdoptionRate: number | null
  aiContributionRate: number | null
  qualityLevel: 'insufficient_data' | 'excellent' | 'good' | 'needs_tuning'
  qualityLabel: string
}

interface Stats {
  totalPhrases: number
  totalIssues: number
  totalUsers: number
  totalPullRequests: number
  totalBatches: number
  pendingSyncBatches: number
  syncedBatches: number
  phrasesByType: Record<string, number>
  batchesByStatus: Record<string, number>
  batchesByReviewStatus?: Record<BatchDisplayStatus, number>
  recentStats: {
    submittedBatches: number
    approvedBatches: number
  }
  aiQuality?: {
    today: AdoptionSummary
    last7Days: AdoptionSummary
    last30Days: AdoptionSummary
    total: AdoptionSummary
    activeReportingUsers30d: number
    countingStartDate?: string
    last30CountingSince?: string | null
  }
}

function formatPct(rate: number | null | undefined) {
  if (rate === null || rate === undefined) return '—'
  return `${(rate * 100).toFixed(1)}%`
}

function qualityColor(level?: AdoptionSummary['qualityLevel']): 'success' | 'primary' | 'danger' | 'default' {
  switch (level) {
    case 'excellent': return 'success'
    case 'good': return 'primary'
    case 'needs_tuning': return 'danger'
    default: return 'default'
  }
}

export default function DashboardPage() {
  const { data: stats, isLoading } = useAPI<Stats>('/api/admin/stats')

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Spinner size="lg" label="加载中..." />
      </div>
    )
  }

  return (
    <div className="min-h-screen">
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <h1 className="text-3xl font-bold mb-8">数据概览</h1>

        <Link href="/admin/billing" className="mb-8 block rounded-lg border border-default-200 px-5 py-4 hover:border-primary">
          <span className="font-semibold text-primary">AI 订阅与用量</span>
          <span className="mt-1 block text-sm text-default-600">查看 AI 推荐采用率趋势、总输入量、用户明细、订单与兑换码</span>
        </Link>

        {/* Word commits and AI adoption */}
        {stats?.aiQuality && (() => {
          const q30 = stats.aiQuality.last30Days
          const qTotal = stats.aiQuality.total
          const qToday = stats.aiQuality.today
          const totalSince = formatCountingSince(stats.aiQuality.countingStartDate)
          const last30Since = formatCountingSince(stats.aiQuality.last30CountingSince)
          return (
            <section className="mb-8">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-xl font-semibold">总输入量与 AI 采用率</h2>
                  <p className="text-xs text-default-500">仅统计客户端纯计数，绝不收集任何词条文本 · 近30天活跃上报用户 {stats.aiQuality.activeReportingUsers30d} 人</p>
                </div>
                <Chip color={qualityColor(q30.qualityLevel)} variant="flat" size="sm">
                  近30天评估：{q30.qualityLabel}
                </Chip>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
                <Card>
                  <CardHeader>
                    <h3 className="text-sm font-medium text-default-600">累计总输入词次</h3>
                  </CardHeader>
                  <CardBody className="pt-0 pb-4 sm:pb-5">
                    <p className="text-3xl font-bold tabular-nums text-primary">{qTotal.wordCommits.toLocaleString('zh-CN')}</p>
                    <p className="mt-1 text-xs text-default-500">
                      空格 {qTotal.spaceWordCommits.toLocaleString('zh-CN')} · Tab {qTotal.tabWordCommits.toLocaleString('zh-CN')} · 今日 {qToday.wordCommits.toLocaleString('zh-CN')}
                    </p>
                    {totalSince && (
                      <div className="mt-0.5 text-[12px] text-default-500">{totalSince}</div>
                    )}
                  </CardBody>
                </Card>
                <Card>
                  <CardHeader>
                    <h3 className="text-sm font-medium text-default-600">近30天 AI 推荐采用率</h3>
                  </CardHeader>
                  <CardBody className="pt-0 pb-4 sm:pb-5">
                    <p className="text-3xl font-bold tabular-nums text-success">{formatPct(q30.adoptionRate)}</p>
                    <p className="mt-1 text-xs text-default-500">
                      采用 {q30.aiAcceptedCount.toLocaleString('zh-CN')} / 展示 {q30.aiShownCount.toLocaleString('zh-CN')} · 累计 {formatPct(qTotal.adoptionRate)}
                    </p>
                    {last30Since && (
                      <div className="mt-0.5 text-[12px] text-default-500">{last30Since}</div>
                    )}
                  </CardBody>
                </Card>
                <Card>
                  <CardHeader>
                    <h3 className="text-sm font-medium text-default-600">AI 纠错采用率（近30天）</h3>
                  </CardHeader>
                  <CardBody className="pt-0 pb-4 sm:pb-5">
                    <p className="text-3xl font-bold tabular-nums text-secondary">{formatPct(q30.correctionAdoptionRate)}</p>
                    <p className="mt-1 text-xs text-default-500">
                      采用 {q30.aiCorrectionAcceptedCount.toLocaleString('zh-CN')} / 展示 {q30.aiCorrectionShownCount.toLocaleString('zh-CN')}
                    </p>
                  </CardBody>
                </Card>
                <Card>
                  <CardHeader>
                    <h3 className="text-sm font-medium text-default-600">AI 输入贡献占比</h3>
                  </CardHeader>
                  <CardBody className="pt-0 pb-4 sm:pb-5">
                    <p className="text-3xl font-bold tabular-nums text-warning">{formatPct(q30.aiContributionRate)}</p>
                    <p className="mt-1 text-xs text-default-500">
                      Tab {q30.aiAcceptedTabCount} · 空格 {q30.aiAcceptedSpaceCount} · 点选/数字 {q30.aiAcceptedOtherCount}
                    </p>
                  </CardBody>
                </Card>
              </div>
            </section>
          )
        })()}

        {/* 基础统计 */}
        <h2 className="text-xl font-semibold mb-4">总览</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">
          <Card>
            <CardHeader>
              <h3 className="text-lg font-semibold">词条总数</h3>
            </CardHeader>
            <CardBody>
              <p className="text-4xl font-bold text-primary">
                {stats?.totalPhrases || 0}
              </p>
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <h3 className="text-lg font-semibold">批次总数</h3>
            </CardHeader>
            <CardBody>
              <p className="text-4xl font-bold text-secondary">
                {stats?.totalBatches || 0}
              </p>
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <h3 className="text-lg font-semibold">讨论总数</h3>
            </CardHeader>
            <CardBody>
              <p className="text-4xl font-bold text-success">
                {stats?.totalIssues || 0}
              </p>
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <h3 className="text-lg font-semibold">用户总数</h3>
            </CardHeader>
            <CardBody>
              <p className="text-4xl font-bold text-warning">
                {stats?.totalUsers || 0}
              </p>
            </CardBody>
          </Card>
        </div>

        {/* 各类型词条统计 */}
        <h2 className="text-xl font-semibold mb-4">词条类型分布</h2>
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 mb-8">
          {stats?.phrasesByType && Object.entries(stats.phrasesByType)
            .sort((a, b) => b[1] - a[1])
            .map(([type, count]) => (
              <Card key={type}>
                <CardBody className="py-4">
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-default-600">{getPhraseTypeLabel(type as PhraseType)}</span>
                    <span className="text-2xl font-bold">{count}</span>
                  </div>
                </CardBody>
              </Card>
            ))}
        </div>

        {/* 批次状态统计 */}
        <h2 className="text-xl font-semibold mb-4">批次状态分布</h2>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
          {stats?.batchesByStatus && (() => {
            const counts = stats.batchesByReviewStatus ?? summarizeBatchStatuses(stats.batchesByStatus)
            const statusOrder: BatchDisplayStatus[] = ['Draft', 'Submitted', 'Reviewed', 'Published']
            return statusOrder.map(status => (
              <Card key={status}>
                <CardBody className="py-4">
                  <div className="flex flex-col gap-2">
                    <BatchStatusSummary batch={{ reviewStatus: status }} />
                    <span className="text-3xl font-bold">{counts[status]}</span>
                  </div>
                </CardBody>
              </Card>
            ))
          })()}
        </div>

        {/* 近期活动统计 */}
        <h2 className="text-xl font-semibold mb-4">近7天活动</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          <Card>
            <CardHeader>
              <h3 className="text-lg font-semibold">新建批次</h3>
            </CardHeader>
            <CardBody>
              <p className="text-4xl font-bold text-primary">
                {stats?.recentStats.submittedBatches || 0}
              </p>
              <p className="text-sm text-default-500 mt-2">近7天内新建并已提交的批次</p>
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <h3 className="text-lg font-semibold">通过批次</h3>
            </CardHeader>
            <CardBody>
              <p className="text-4xl font-bold text-success">
                {stats?.recentStats.approvedBatches || 0}
              </p>
              <p className="text-sm text-default-500 mt-2">近7天内通过审核的批次</p>
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <h3 className="text-lg font-semibold">待同步批次</h3>
            </CardHeader>
            <CardBody>
              <p className="text-4xl font-bold text-warning">
                {stats?.pendingSyncBatches || 0}
              </p>
              <p className="text-sm text-default-500 mt-2">已通过但未同步到 GitHub</p>
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <h3 className="text-lg font-semibold">已同步批次</h3>
            </CardHeader>
            <CardBody>
              <p className="text-4xl font-bold text-secondary">
                {stats?.syncedBatches || 0}
              </p>
              <p className="text-sm text-default-500 mt-2">已成功同步到 GitHub 的批次</p>
            </CardBody>
          </Card>
        </div>
      </main>
    </div>
  )
}
