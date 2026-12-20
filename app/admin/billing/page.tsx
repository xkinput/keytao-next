'use client'

import { useState } from 'react'
import { Tabs, Tab } from '@heroui/react'
import {
  Button, Card, CardBody, Input, Spinner, Table, TableBody, TableCell, TableColumn, TableHeader, TableRow,
} from '@/lib/heroui-compat'
import { apiRequest, useAPI } from '@/lib/hooks/useSWR'
import { dateText, matchesUser, money, OrdersTable, PlanChip, selectClass, userName, type BillingUser, type Order } from './shared'
import RedemptionCodes from './RedemptionCodes'
import PlanUsageDetails from '../users/PlanUsageDetails'

type Overview = { activeSubscribers: number; activeTrials: number; today: { predict: number; transform: number }; monthRevenueFen: number }
const sortOptions = {
  today: ['今日总调用', (u: BillingUser) => u.aiUsage.todayPredict + u.aiUsage.todayTransform],
  month: ['本月总调用', (u: BillingUser) => u.aiUsage.monthPredict + u.aiUsage.monthTransform],
  total: ['累计总调用', (u: BillingUser) => u.aiUsage.totalPredict + u.aiUsage.totalTransform],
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
      <div className="flex flex-wrap items-end gap-3">
        <Input className="max-w-xs" label="搜索用户" placeholder="用户 ID、登录名、昵称、邮箱" value={query} onValueChange={setQuery} />
        <select aria-label="按用量从高到低排序" className={selectClass} value={sort} onChange={event => setSort(event.target.value as keyof typeof sortOptions)}>
          {Object.entries(sortOptions).map(([key, [label]]) => <option key={key} value={key}>按{label}排序↓</option>)}
        </select>
      </div>
      {selectedUser && (
        <Card className="border border-primary/30 bg-content1">
          <CardBody className="space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-base font-semibold">
                快捷分配：{userName(selectedUser)} · #{selectedUser.id}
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
      <div className="overflow-x-auto">
        <Table aria-label="用户用量明细">
          <TableHeader>
            <TableColumn>用户</TableColumn><TableColumn>订阅计划</TableColumn><TableColumn>到期时间</TableColumn>
            <TableColumn>单次额度（剩 / 已用）</TableColumn>
            <TableColumn>今日（联想 / 润色）</TableColumn><TableColumn>本月（联想 / 润色）</TableColumn>
            <TableColumn>总计（联想 / 润色）</TableColumn><TableColumn>累计估算 Token</TableColumn>
            <TableColumn>操作</TableColumn>
          </TableHeader>
          <TableBody emptyContent="没有符合条件的用户">
            {users.map(user => (
              <TableRow key={user.id}>
                <TableCell>{userName(user)} · #{user.id}</TableCell>
                <TableCell><PlanChip subscription={user.subscription} /></TableCell>
                <TableCell>{dateText(user.subscription.expiresAt)}</TableCell>
                <TableCell className="whitespace-nowrap text-xs font-mono">
                  <div>联想 {user.subscription.bonusPredictBalance} / 已用 {user.subscription.bonusPredictUsed ?? 0}</div>
                  <div>润色 {user.subscription.bonusTransformBalance} / 已用 {user.subscription.bonusTransformUsed ?? 0}</div>
                </TableCell>
                <TableCell>{user.aiUsage.todayPredict} / {user.aiUsage.todayTransform}</TableCell>
                <TableCell>{user.aiUsage.monthPredict} / {user.aiUsage.monthTransform}</TableCell>
                <TableCell>{user.aiUsage.totalPredict} / {user.aiUsage.totalTransform}</TableCell>
                <TableCell>{user.aiUsage.totalTokens.toLocaleString('zh-CN')}</TableCell>
                <TableCell>
                  <Button
                    size="sm"
                    variant={selectedUser?.id === user.id ? 'solid' : 'flat'}
                    color="primary"
                    onPress={() => setSelectedUser(current => (current?.id === user.id ? null : user))}
                  >
                    {selectedUser?.id === user.id ? '正在分配' : '分配套餐 / 额度'}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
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
        if (order.status !== 'PENDING') return '—'
        if (order.channel === 'XORPAY_WECHAT' || order.channel === 'XORPAY_ALIPAY') {
          return (
            <Button size="sm" variant="flat" color="primary" isDisabled={busy} onPress={() => action(order, 'sync')}>
              同步 XorPay 状态
            </Button>
          )
        }
        if (order.channel === 'MANUAL_QR') {
          return (
            <div className="flex gap-2 whitespace-nowrap">
              <Button size="sm" color="primary" isDisabled={busy} onPress={() => action(order, 'confirm')}>确认到账并开通</Button>
              <Button size="sm" variant="flat" isDisabled={busy} onPress={() => action(order, 'cancel')}>取消</Button>
            </div>
          )
        }
        return '—'
      }} />
    </>
  )
}

export default function BillingPage() {
  const { data, error, mutate } = useAPI<Overview>('/api/admin/billing/overview')
  const cards = [
    ['活跃订阅人数', data?.activeSubscribers],
    ['试用中人数', data?.activeTrials],
    ['今日 AI 总调用', data && (data.today.predict + data.today.transform)],
    ['本月营收', data && money(data.monthRevenueFen)],
  ]
  return (
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <h1 className="text-3xl font-bold">AI 订阅与用量中心</h1>
      {error && <p role="alert" className="text-danger">{error.message}</p>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map(([label, value]) => (
          <Card key={label}>
            <CardBody>
              <h2 className="text-sm text-default-600">{label}</h2>
              <p className="mt-2 text-2xl font-bold tabular-nums">{value ?? '—'}</p>
            </CardBody>
          </Card>
        ))}
      </div>
      <Tabs defaultSelectedKey="usage">
        <Tabs.List aria-label="AI 订阅后台">
          <Tab id="usage">用户用量明细<Tabs.Indicator /></Tab>
          <Tab id="orders">支付订单<Tabs.Indicator /></Tab>
          <Tab id="codes">兑换码管理<Tabs.Indicator /></Tab>
        </Tabs.List>
        <Tabs.Panel id="usage" className="pt-4"><UsersUsage onOverviewChange={() => mutate()} /></Tabs.Panel>
        <Tabs.Panel id="orders" className="pt-4"><PaymentOrders onChange={() => mutate()} /></Tabs.Panel>
        <Tabs.Panel id="codes" className="pt-4"><RedemptionCodes /></Tabs.Panel>
      </Tabs>
    </main>
  )
}
