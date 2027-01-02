'use client'

import { useState } from 'react'
import { Tabs, Tab } from '@heroui/react'
import { IconDotsVertical } from '@tabler/icons-react'
import {
  Button, Card, CardBody, Chip, Dropdown, DropdownItem, DropdownMenu, DropdownTrigger, Input, Spinner,
  Table, TableBody, TableCell, TableColumn, TableHeader, TableRow,
} from '@/lib/heroui-compat'
import { apiRequest, useAPI } from '@/lib/hooks/useSWR'
import {
  matchesUser, money, OrdersTable, PlanStatusCell, QuotaCell, selectClass, UserIdentityCell, userName,
  type BillingUser, type Order,
} from './shared'
import RedemptionCodes from './RedemptionCodes'
import PlanUsageDetails from '../users/PlanUsageDetails'
import { formatCountingSince } from '../usage/chartHelpers'

type AdoptionSummary = {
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
type DailyAdoptionPoint = AdoptionSummary & { dateKey: string }
type Overview = {
  activeSubscribers: number
  activeTrials: number
  today: { predict: number; transform: number }
  monthRevenueFen: number
  aiQuality?: {
    today: AdoptionSummary
    last7Days: AdoptionSummary
    last30Days: AdoptionSummary
    total: AdoptionSummary
    activeReportingUsers30d: number
    dailySeries: DailyAdoptionPoint[]
    countingStartDate?: string
    last30CountingSince?: string | null
  }
}
const pct = (rate: number | null | undefined) =>
  rate === null || rate === undefined ? '—' : `${(rate * 100).toFixed(1)}%`
const qualityTone = (level?: AdoptionSummary['qualityLevel']): 'success' | 'primary' | 'danger' | 'default' =>
  level === 'excellent' ? 'success' : level === 'good' ? 'primary' : level === 'needs_tuning' ? 'danger' : 'default'

const sortOptions = {
  today: ['今日总调用', (u: BillingUser) => u.aiUsage.todayPredict + u.aiUsage.todayTransform],
  month: ['本月总调用', (u: BillingUser) => u.aiUsage.monthPredict + u.aiUsage.monthTransform],
  total: ['累计总调用', (u: BillingUser) => u.aiUsage.totalPredict + u.aiUsage.totalTransform],
  words: ['总输入词次', (u: BillingUser) => u.aiUsage.wordCommits ?? 0],
  adoption: ['AI 采用率', (u: BillingUser) => u.aiUsage.adoptionRate ?? -1],
  tokens: ['累计 Token', (u: BillingUser) => u.aiUsage.totalTokens],
} as const

function UsersUsage({ onOverviewChange }: { onOverviewChange: () => Promise<unknown> }) {
  const { data, error, isLoading, mutate } = useAPI<{ users: BillingUser[] }>('/api/admin/users')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<keyof typeof sortOptions>('month')
  const [selectedUser, setSelectedUser] = useState<BillingUser | null>(null)
  const usageRank = sortOptions[sort][1]
  const users = (data?.users ?? []).filter(user => matchesUser(user, query))
    .sort((a, b) => usageRank(b) - usageRank(a) || a.id - b.id)
  if (error && !data) return <p role="alert">{error.message}</p>
  if (isLoading) return <Spinner label="加载用量…" />
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <Input
          aria-label="搜索用户"
          className="w-full max-w-xs"
          placeholder="搜索用户"
          value={query}
          onValueChange={setQuery}
        />
        <select
          aria-label="按用量从高到低排序"
          className={selectClass}
          value={sort}
          onChange={event => setSort(event.target.value as keyof typeof sortOptions)}
        >
          {Object.entries(sortOptions).map(([key, [label]]) => <option key={key} value={key}>按{label}排序 ↓</option>)}
        </select>
      </div>
      {selectedUser && (
        <Card className="border border-primary/30 bg-content1">
          <CardBody className="space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-base font-semibold">
                {userName(selectedUser)} · #{selectedUser.id}
              </div>
              <Button size="sm" variant="light" onPress={() => setSelectedUser(null)}>收起</Button>
            </div>
            <PlanUsageDetails
              userId={selectedUser.id}
              compact
              onChange={async () => { await Promise.all([mutate(), onOverviewChange()]) }}
            />
          </CardBody>
        </Card>
      )}
      <Table aria-label="用户用量明细">
        <TableHeader>
          <TableColumn>用户</TableColumn>
          <TableColumn>套餐</TableColumn>
          <TableColumn>今天还剩</TableColumn>
          <TableColumn>本月还剩</TableColumn>
          <TableColumn>额度包还剩</TableColumn>
          <TableColumn>累计已用</TableColumn>
          <TableColumn pin="right" aria-label="操作"><span className="sr-only">操作</span></TableColumn>
        </TableHeader>
        <TableBody emptyContent="没有符合条件的用户">
          {users.map(user => {
            const isSelected = selectedUser?.id === user.id
            return (
              <TableRow key={user.id} data-selected={isSelected ? 'true' : undefined}>
                <TableCell><UserIdentityCell user={user} /></TableCell>
                <TableCell><PlanStatusCell subscription={user.subscription} /></TableCell>
                <TableCell><QuotaCell pair={user.aiQuota.today} /></TableCell>
                <TableCell><QuotaCell pair={user.aiQuota.period} /></TableCell>
                <TableCell><QuotaCell pair={user.aiQuota.pack} /></TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">
                  <div className="space-y-0.5 text-sm leading-snug">
                    <div>
                      <span className="mr-1.5 text-[11.5px] text-default-500">联想</span>
                      <span className="font-semibold text-foreground">{user.aiUsage.totalPredict.toLocaleString('zh-CN')}</span>
                    </div>
                    <div>
                      <span className="mr-1.5 text-[11.5px] text-default-500">润色</span>
                      <span className="font-semibold text-foreground">{user.aiUsage.totalTransform.toLocaleString('zh-CN')}</span>
                    </div>
                    <div className="text-[11.5px] text-default-500">
                      输入 {(user.aiUsage.wordCommits ?? 0).toLocaleString('zh-CN')} 词
                    </div>
                  </div>
                </TableCell>
                <TableCell className="w-auto min-w-max flex-1">
                  <Button
                    size="sm"
                    variant={isSelected ? 'solid' : 'flat'}
                    color="primary"
                    onPress={() => setSelectedUser(current => (current?.id === user.id ? null : user))}
                  >
                    {isSelected ? '收起' : '分配'}
                  </Button>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}

function PaymentOrders({ onChange }: { onChange: () => Promise<unknown> }) {
  const { data, error, isLoading, mutate } = useAPI<{ orders: Order[] }>('/api/admin/billing/orders')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  async function action(order: Order, operation: 'confirm' | 'cancel' | 'sync') {
    if (operation === 'cancel' && !window.confirm(`取消订单 ${order.orderNo}？`)) return
    setBusy(true)
    setFailure('')
    try {
      await apiRequest(`/api/admin/billing/orders/${encodeURIComponent(order.orderNo)}/${operation}`, { method: 'POST' })
      await Promise.all([mutate(), onChange()])
    } catch (error) {
      setFailure(error instanceof Error ? error.message : '订单更新失败')
    } finally {
      setBusy(false)
    }
  }
  if (error && !data) return <p role="alert">{error.message}</p>
  if (isLoading) return <Spinner label="加载订单…" />
  return (
    <>
      {failure && <p role="alert" className="mb-3 text-danger">{failure}</p>}
      <OrdersTable orders={data?.orders ?? []} actions={order => {
        if (order.status !== 'PENDING') return <span className="text-default-400">—</span>
        if (order.channel === 'XORPAY_WECHAT' || order.channel === 'XORPAY_ALIPAY') {
          return (
            <Button size="sm" variant="flat" color="primary" isDisabled={busy} onPress={() => action(order, 'sync')}>
              同步
            </Button>
          )
        }
        if (order.channel === 'MANUAL_QR') {
          return (
            <div className="inline-flex items-center justify-end gap-1.5">
              <div className="hidden items-center gap-1.5 sm:inline-flex">
                <Button size="sm" color="primary" isDisabled={busy} onPress={() => action(order, 'confirm')}>确认</Button>
                <Button size="sm" variant="flat" isDisabled={busy} onPress={() => action(order, 'cancel')}>取消</Button>
              </div>
              <div className="sm:hidden">
                <Dropdown>
                  <DropdownTrigger>
                    <Button isIconOnly size="sm" variant="flat" isDisabled={busy} aria-label="订单操作">
                      <IconDotsVertical aria-hidden="true" className="h-4 w-4" />
                    </Button>
                  </DropdownTrigger>
                  <DropdownMenu>
                    <DropdownItem key="confirm" onPress={() => void action(order, 'confirm')}>确认到账并开通</DropdownItem>
                    <DropdownItem key="cancel" className="text-danger" onPress={() => void action(order, 'cancel')}>取消订单</DropdownItem>
                  </DropdownMenu>
                </Dropdown>
              </div>
            </div>
          )
        }
        return <span className="text-default-400">—</span>
      }} />
    </>
  )
}

function AiQualityPanel({ aiQuality }: { aiQuality?: Overview['aiQuality'] }) {
  if (!aiQuality) return <Spinner label="加载采用率统计…" />
  const periods: Array<[string, AdoptionSummary]> = [
    ['今日', aiQuality.today],
    ['近 7 天', aiQuality.last7Days],
    ['近 30 天', aiQuality.last30Days],
    ['历史累计', aiQuality.total],
  ]
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-default-200 px-4 py-3 text-sm">
        <div>
          <span className="font-semibold">AI 采用率（近 30 天）</span>
          <span className="ml-2 text-default-500">仅统计脱敏计数，不采集任何输入词条 · 活跃上报用户 {aiQuality.activeReportingUsers30d} 人</span>
        </div>
        <Chip color={qualityTone(aiQuality.last30Days.qualityLevel)} variant="flat" size="sm">
          {aiQuality.last30Days.qualityLabel}
        </Chip>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
        {periods.map(([label, item]) => (
          <Card key={label}>
            <CardBody className="space-y-1.5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-medium text-default-600">{label}</h3>
                <Chip color={qualityTone(item.qualityLevel)} variant="flat" size="sm">
                  采用率 {pct(item.adoptionRate)}
                </Chip>
              </div>
              <p className="text-2xl font-bold tabular-nums">{item.wordCommits.toLocaleString('zh-CN')} 词</p>
              <p className="text-xs text-default-500">
                空格 {item.spaceWordCommits.toLocaleString('zh-CN')} · Tab {item.tabWordCommits.toLocaleString('zh-CN')}
              </p>
              <p className="text-xs text-default-500">
                AI 采用 {item.aiAcceptedCount.toLocaleString('zh-CN')} / 展示 {item.aiShownCount.toLocaleString('zh-CN')} · 贡献占比 {pct(item.aiContributionRate)}
              </p>
              <p className="text-xs text-default-500">
                选词来源：Tab {item.aiAcceptedTabCount} · 空格 {item.aiAcceptedSpaceCount} · 点选/数字 {item.aiAcceptedOtherCount}
              </p>
              <p className="text-xs text-default-500">
                纠错采用率：{pct(item.correctionAdoptionRate)}（{item.aiCorrectionAcceptedCount} / {item.aiCorrectionShownCount}）
              </p>
            </CardBody>
          </Card>
        ))}
      </div>
      <Table aria-label="近14天输入量与AI采用率趋势" pinLast={false}>
        <TableHeader>
          <TableColumn>日期</TableColumn>
          <TableColumn className="text-right">输入词数</TableColumn>
          <TableColumn className="text-right">AI 展示</TableColumn>
          <TableColumn className="text-right">AI 采用</TableColumn>
          <TableColumn className="text-right">采用率</TableColumn>
          <TableColumn className="text-right">贡献占比</TableColumn>
          <TableColumn className="text-right">纠错采用率</TableColumn>
        </TableHeader>
        <TableBody emptyContent="近14天暂无客户端上报记录">
          {aiQuality.dailySeries.map(row => (
            <TableRow key={row.dateKey}>
              <TableCell className="whitespace-nowrap font-mono text-xs">{row.dateKey}</TableCell>
              <TableCell className="whitespace-nowrap text-right tabular-nums">
                <div className="font-medium text-foreground">{row.wordCommits.toLocaleString('zh-CN')}</div>
                <div className="text-[11px] text-default-500">
                  空 {row.spaceWordCommits.toLocaleString('zh-CN')} · Tab {row.tabWordCommits.toLocaleString('zh-CN')}
                </div>
              </TableCell>
              <TableCell className="whitespace-nowrap text-right tabular-nums">{row.aiShownCount.toLocaleString('zh-CN')}</TableCell>
              <TableCell className="whitespace-nowrap text-right tabular-nums">{row.aiAcceptedCount.toLocaleString('zh-CN')}</TableCell>
              <TableCell className="whitespace-nowrap text-right font-semibold tabular-nums">{pct(row.adoptionRate)}</TableCell>
              <TableCell className="whitespace-nowrap text-right tabular-nums">{pct(row.aiContributionRate)}</TableCell>
              <TableCell className="whitespace-nowrap text-right tabular-nums">
                <div>{pct(row.correctionAdoptionRate)}</div>
                <div className="text-[11px] text-default-500">{row.aiCorrectionAcceptedCount} / {row.aiCorrectionShownCount}</div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

export default function BillingPage() {
  const { data, error, mutate } = useAPI<Overview>('/api/admin/billing/overview')
  const last30Since = formatCountingSince(data?.aiQuality?.last30CountingSince)
  const totalSince = formatCountingSince(data?.aiQuality?.countingStartDate)
  const cards: Array<[string, string | number | undefined, string | null]> = [
    ['活跃订阅人数', data?.activeSubscribers, null],
    ['今日 AI 总调用', data && (data.today.predict + data.today.transform), null],
    ['近30天 AI 采用率', data?.aiQuality ? pct(data.aiQuality.last30Days.adoptionRate) : undefined, last30Since],
    ['累计输入词次', data?.aiQuality ? data.aiQuality.total.wordCommits.toLocaleString('zh-CN') : undefined, totalSince],
    ['本月营收', data && money(data.monthRevenueFen), null],
  ]
  return (
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <h1 className="text-3xl font-bold">AI 订阅与用量</h1>
      {error && <p role="alert" className="text-danger">{error.message}</p>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {cards.map(([label, value, note]) => (
          <Card key={label}>
            <CardBody>
              <h2 className="text-sm text-default-600">{label}</h2>
              <p className="mt-2 text-2xl font-bold tabular-nums">{value ?? '—'}</p>
              {note && <div className="mt-0.5 text-[12px] text-default-500">{note}</div>}
            </CardBody>
          </Card>
        ))}
      </div>
      <Tabs defaultSelectedKey="quality">
        <div className="overflow-x-auto pb-0.5">
          <Tabs.List aria-label="AI 订阅后台" className="min-w-max">
            <Tab id="quality" className="w-auto min-w-max flex-1">AI 采用率<Tabs.Indicator /></Tab>
            <Tab id="usage" className="w-auto min-w-max flex-1">用户用量明细<Tabs.Indicator /></Tab>
            <Tab id="orders" className="w-auto min-w-max flex-1">支付订单<Tabs.Indicator /></Tab>
            <Tab id="codes" className="w-auto min-w-max flex-1">兑换码管理<Tabs.Indicator /></Tab>
          </Tabs.List>
        </div>
        <Tabs.Panel id="quality" className="pt-4"><AiQualityPanel aiQuality={data?.aiQuality} /></Tabs.Panel>
        <Tabs.Panel id="usage" className="pt-4"><UsersUsage onOverviewChange={() => mutate()} /></Tabs.Panel>
        <Tabs.Panel id="orders" className="pt-4"><PaymentOrders onChange={() => mutate()} /></Tabs.Panel>
        <Tabs.Panel id="codes" className="pt-4"><RedemptionCodes /></Tabs.Panel>
      </Tabs>
    </main>
  )
}
