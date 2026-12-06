'use client'

import { Chip, Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/lib/heroui-compat'
import type { ReactNode } from 'react'

export const planOptions = {
  free: '免费', trial: '试用', lite_monthly: '轻享 Lite（月付）', lite_yearly: '轻享 Lite（年付）',
  pro_monthly: '专业 Pro（月付）', pro_yearly: '专业 Pro（年付）',
  max_monthly: '旗舰 Max（月付）', max_yearly: '旗舰 Max（年付）',
}
export const tierOptions = {
  unlimited: ['无限', 'secondary'], max: ['旗舰 Max', 'secondary'], pro: ['专业 Pro', 'primary'],
  lite: ['轻享 Lite', 'success'], trial: ['试用中', 'warning'], free: ['免费', 'default'], expired: ['已过期', 'danger'],
} as const

export type Subscription = {
  tier: 'free' | 'trial' | 'lite' | 'pro' | 'max'
  planSlug: string
  planName: string
  status: string
  expiresAt: string | null
  isUnlimited: boolean
  bonusPredictBalance: number
  bonusTransformBalance: number
}
type Identity = { id: number; name: string | null; nickname: string | null }
export type BillingUser = Identity & {
  email: string | null
  subscription: Subscription
  aiUsage: {
    todayPredict: number; todayTransform: number
    monthPredict: number; monthTransform: number
    totalPredict: number; totalTransform: number; totalTokens: number
  }
}
export type Order = {
  orderNo: string; plan: { name: string }; user: Identity; channel: string
  amountFen: number; payerNote: string | null; status: string; createdAt: string
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' })
const moneyFormat = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' })
export const dateText = (value: string | null) => value ? dateFormat.format(new Date(value)) : '—'
export const money = (fen: number) => moneyFormat.format(fen / 100)
export const userName = (user: Identity) => user.nickname || user.name || `#${user.id}`
export const matchesUser = (user: BillingUser, query: string) =>
  [user.id, `#${user.id}`, user.name, user.nickname, user.email].some(value => String(value ?? '').toLowerCase().includes(query.trim().toLowerCase()))

export function subscriptionTier(subscription: Subscription) {
  if (subscription.isUnlimited) return 'unlimited'
  if (subscription.tier === 'free') return 'free'
  if (subscription.status === 'EXPIRED') return 'expired'
  if (subscription.status === 'ACTIVE' || subscription.status === 'TRIAL') return subscription.tier
  return 'free'
}

export function PlanChip({ subscription }: { subscription: Subscription }) {
  const [label, color] = tierOptions[subscriptionTier(subscription)]
  return <Chip color={color} variant="flat" size="sm">{label}</Chip>
}

export const selectClass = 'rounded-md border border-default-300 bg-background px-3 py-2 text-sm'

export function PlanSelect({ allowFreeTrial = false }: { allowFreeTrial?: boolean }) {
  return (
    <label className="grid gap-1 text-sm">
      订阅计划
      <select name="planSlug" className={selectClass} defaultValue={allowFreeTrial ? 'lite_monthly' : ''}>
        {!allowFreeTrial && <option value="">仅附加额度</option>}
        {Object.entries(planOptions)
          .filter(([slug]) => allowFreeTrial || (slug !== 'free' && slug !== 'trial'))
          .map(([slug, label]) => <option key={slug} value={slug}>{label}</option>)}
      </select>
    </label>
  )
}

export function NumberField({ label, name, min = 0, max = 2_147_483_647, defaultValue }: {
  label: string; name: string; min?: number; max?: number; defaultValue?: string
}) {
  return (
    <label className="grid gap-1 text-sm">
      {label}
      <input className={selectClass} name={name} type="number" min={min} max={max} step={1} defaultValue={defaultValue} />
    </label>
  )
}

export function formNumber(form: FormData, name: string) {
  const value = form.get(name)
  return value ? Number(value) : undefined
}

const orderStatus: Record<string, string> = {
  PENDING: '待付款', PAID: '已付款', FAILED: '失败', CANCELED: '已取消', REFUNDED: '已退款',
}
const channelNames: Record<string, string> = {
  MANUAL_QR: '人工收款码', LANTU_WECHAT: '蓝兔微信', LANTU_ALIPAY: '蓝兔支付宝',
  AFDIAN: '爱发电', REDEEM_CODE: '兑换码', APPLE_IAP: 'Apple IAP', GOOGLE_PLAY: 'Google Play',
}

export function OrdersTable({ orders, actions }: { orders: Order[]; actions?: (order: Order) => ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <Table aria-label="支付订单">
        <TableHeader>
          <TableColumn>订单号</TableColumn><TableColumn>用户</TableColumn><TableColumn>计划</TableColumn>
          <TableColumn>渠道</TableColumn><TableColumn>金额</TableColumn><TableColumn>备注</TableColumn>
          <TableColumn>状态</TableColumn><TableColumn>创建时间</TableColumn>
          {actions ? [<TableColumn key="actions">操作</TableColumn>] : []}
        </TableHeader>
        <TableBody emptyContent="暂无订单">
          {orders.map(order => (
            <TableRow key={order.orderNo}>
              <TableCell className="whitespace-nowrap">{order.orderNo}</TableCell>
              <TableCell>{userName(order.user)} · #{order.user.id}</TableCell>
              <TableCell>{order.plan.name}</TableCell><TableCell>{channelNames[order.channel] ?? order.channel}</TableCell>
              <TableCell>{money(order.amountFen)}</TableCell><TableCell className="max-w-48 break-all">{order.payerNote || '—'}</TableCell>
              <TableCell>{orderStatus[order.status] ?? order.status}</TableCell><TableCell>{dateText(order.createdAt)}</TableCell>
              {actions ? [<TableCell key="actions">{actions(order)}</TableCell>] : []}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
