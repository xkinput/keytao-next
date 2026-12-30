'use client'

import { Chip, Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/lib/heroui-compat'
import { formatExpiryInWords, type AiQuotaRemainingView, type QuotaMeter, type QuotaPair } from '@/lib/services/aiQuota'
import type { ReactNode } from 'react'

export const planOptions = {
  free: '免费', trial: '试用', lite_monthly: '轻享 Lite（月付）', lite_yearly: '轻享 Lite（年付）',
  pro_monthly: '专业 Pro（月付）', pro_yearly: '专业 Pro（年付）',
  max_monthly: '旗舰 Max（月付）', max_yearly: '旗舰 Max（年付）',
}
export const tierOptions = {
  max: ['旗舰 Max', 'secondary'], pro: ['专业 Pro', 'primary'],
  lite: ['轻享 Lite', 'success'], trial: ['试用中', 'warning'], free: ['未订阅', 'default'], expired: ['已过期', 'danger'],
} as const

export type Subscription = {
  tier: 'free' | 'trial' | 'lite' | 'pro' | 'max'
  planSlug: string
  planName: string
  status: string
  expiresAt: string | null
  hasUsedTrial?: boolean
  trialClaimedAt?: string | null
  isUnlimited: boolean
  bonusPredictBalance: number
  bonusTransformBalance: number
  bonusPredictUsed?: number
  bonusTransformUsed?: number
}
export type Identity = { id: number; name: string | null; nickname: string | null; email?: string | null }
export type BillingUser = Identity & {
  email: string | null
  subscription: Subscription
  aiUsage: {
    todayPredict: number; todayTransform: number
    monthPredict: number; monthTransform: number
    totalPredict: number; totalTransform: number; totalTokens: number
    wordCommits?: number; spaceWordCommits?: number; tabWordCommits?: number
    aiShownCount?: number; aiAcceptedCount?: number; adoptionRate?: number | null
  }
  aiQuota: AiQuotaRemainingView
}
export type Order = {
  orderNo: string
  purpose?: string
  plan: { slug?: string; name: string } | null
  user: Identity
  channel: string
  amountFen: number
  payerNote: string | null
  sponsorMessage?: string | null
  xorpayAoid?: string | null
  xorpayStatus?: string | null
  providerTradeNo?: string | null
  status: string
  paidAt?: string | null
  createdAt: string
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' })
const moneyFormat = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' })
export const dateText = (value: string | null) => value ? dateFormat.format(new Date(value)) : '—'
export const money = (fen: number) => moneyFormat.format(fen / 100)
export const userName = (user: Identity) => {
  if (user.nickname && user.name && user.nickname !== user.name) {
    return `${user.nickname} (@${user.name})`
  }
  return user.nickname || user.name || `#${user.id}`
}
export const matchesUser = (user: BillingUser, query: string) =>
  [user.id, `#${user.id}`, user.name, user.nickname, user.email].some(value => String(value ?? '').toLowerCase().includes(query.trim().toLowerCase()))

export function subscriptionTier(subscription: Subscription) {
  if (subscription.tier === 'free') return 'free'
  if (subscription.status === 'EXPIRED') return 'expired'
  if (subscription.status === 'ACTIVE' || subscription.status === 'TRIAL') return subscription.tier
  return 'free'
}

export function PlanChip({ subscription }: { subscription: Subscription }) {
  const [label, color] = tierOptions[subscriptionTier(subscription)]
  return <Chip color={color} variant="flat" size="sm">{label}</Chip>
}

export function PlanStatusCell({ subscription }: { subscription: Subscription }) {
  const expiry = formatExpiryInWords(subscription.expiresAt, subscription.status)
  return (
    <div className="flex flex-col items-start gap-1 whitespace-nowrap">
      <PlanChip subscription={subscription} />
      {expiry && <span className="text-[11.5px] leading-tight text-default-500 tabular-nums">{expiry}</span>}
    </div>
  )
}

export function UserIdentityCell({ user }: { user: Identity }) {
  const primary = user.nickname || user.name || `#${user.id}`
  const secondary = user.nickname && user.name && user.nickname !== user.name
    ? `@${user.name} · #${user.id}`
    : `#${user.id}`
  const fullTitle = user.nickname && user.name && user.nickname !== user.name
    ? `${user.nickname} (@${user.name}) #${user.id}`
    : `${primary} (#${user.id})`
  return (
    <div className="min-w-0 max-w-[132px] sm:max-w-[200px]" title={fullTitle}>
      <div className="truncate font-semibold leading-snug text-foreground">{primary}</div>
      <div className="mt-0.5 truncate text-[11.5px] leading-tight text-default-500 tabular-nums">{secondary}</div>
    </div>
  )
}

function QuotaRow({ label, meter }: { label: string; meter: QuotaMeter }) {
  if (meter.total <= 0) {
    return (
      <div className="grid min-w-[104px] grid-cols-[28px_auto_1fr] items-baseline gap-x-1.5 tabular-nums whitespace-nowrap">
        <span className="text-[11.5px] text-default-500">{label}</span>
        <span className="text-sm font-normal text-default-400">—</span>
      </div>
    )
  }
  const ratio = meter.left / meter.total
  const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)))
  const isZero = meter.left <= 0
  const isLow = !isZero && ratio <= 0.2
  const numberClass = isZero
    ? 'text-danger'
    : isLow
      ? 'text-warning-600 dark:text-warning'
      : 'text-foreground'
  const barClass = isZero
    ? 'bg-danger'
    : isLow
      ? 'bg-warning'
      : 'bg-primary'
  return (
    <div className="grid min-w-[104px] grid-cols-[28px_auto_1fr] items-baseline gap-x-1.5 tabular-nums whitespace-nowrap">
      <span className="text-[11.5px] text-default-500">{label}</span>
      <strong className={`text-[14px] font-semibold leading-tight ${numberClass}`}>
        {meter.left.toLocaleString('zh-CN')}
      </strong>
      <span className="text-xs text-default-500">/ {meter.total.toLocaleString('zh-CN')}</span>
      <div className="col-span-full mt-[3px] h-[3px] overflow-hidden rounded-full bg-default-200/80 dark:bg-default-100">
        <div className={`h-full rounded-full ${barClass}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

export function QuotaCell({ pair }: { pair: QuotaPair }) {
  return (
    <div className="space-y-2">
      <QuotaRow label="联想" meter={pair.predict} />
      <QuotaRow label="润色" meter={pair.transform} />
    </div>
  )
}

export const selectClass = 'h-10 rounded-md border border-default-200 bg-field px-3 text-sm text-foreground'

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

const orderStatus: Record<string, { label: string; color: 'success' | 'warning' | 'danger' | 'default' }> = {
  PENDING: { label: '待付款', color: 'warning' },
  PAID: { label: '已收款', color: 'success' },
  FAILED: { label: '失败', color: 'danger' },
  CANCELED: { label: '已取消', color: 'default' },
  REFUNDED: { label: '已退款', color: 'danger' },
}
const xorpayStatusLabel: Record<string, { label: string; color: 'success' | 'warning' | 'danger' | 'default' }> = {
  success: { label: '已回调确认', color: 'success' },
  payed: { label: '已收款待回调', color: 'success' },
  new: { label: '等待支付', color: 'warning' },
  expire: { label: '已过期', color: 'default' },
  not_exist: { label: '未找到', color: 'default' },
  fee_error: { label: '余额不足', color: 'danger' },
}
const channelNames: Record<string, string> = {
  XORPAY_WECHAT: 'XorPay 微信',
  XORPAY_ALIPAY: 'XorPay 支付宝',
  MANUAL_QR: '人工收款码',
  LANTU_WECHAT: '蓝兔微信',
  LANTU_ALIPAY: '蓝兔支付宝',
  AFDIAN: '爱发电',
  REDEEM_CODE: '兑换码',
  APPLE_IAP: 'Apple IAP',
  GOOGLE_PLAY: 'Google Play',
  ADMIN_GRANT: '后台发放',
  TRIAL: '免费体验',
}

export function OrdersTable({ orders, actions }: { orders: Order[]; actions?: (order: Order) => ReactNode }) {
  return (
    <Table aria-label="支付订单">
      <TableHeader>
        <TableColumn>订单</TableColumn>
        <TableColumn>用户</TableColumn>
        <TableColumn className="text-right">金额 / 渠道</TableColumn>
        <TableColumn>内容 / 备注</TableColumn>
        <TableColumn>状态</TableColumn>
        <TableColumn>时间</TableColumn>
        {actions ? [<TableColumn key="actions" pin="right">操作</TableColumn>] : []}
      </TableHeader>
      <TableBody emptyContent="暂无订单">
        {orders.map(order => {
          const st = orderStatus[order.status] ?? { label: order.status, color: 'default' as const }
          const xp = order.xorpayStatus ? xorpayStatusLabel[order.xorpayStatus] : null
          const isSponsor = order.purpose === 'SPONSOR'
          const isAdminGrant = order.purpose === 'ADMIN_GRANT' || order.channel === 'ADMIN_GRANT'
          const isTrial = order.purpose === 'TRIAL' || order.channel === 'TRIAL'
          const displayStatus = isTrial && order.status === 'PAID'
            ? { label: '已领取', color: 'success' as const }
            : st
          const contentTitle = isSponsor
            ? '项目赞助'
            : (order.plan?.name ?? (isAdminGrant ? '额度 / 订阅调整' : isTrial ? 'Trial' : '—'))
          const noteText = order.sponsorMessage || order.payerNote || ''
          return (
            <TableRow key={order.orderNo}>
              <TableCell>
                <div className="min-w-0 max-w-[132px] sm:max-w-[200px]" title={order.orderNo}>
                  <div className="truncate font-mono text-xs text-foreground">{order.orderNo}</div>
                  <div className="mt-1">
                    <Chip
                      size="sm"
                      variant="flat"
                      color={isSponsor ? 'secondary' : isAdminGrant ? 'warning' : isTrial ? 'success' : 'primary'}
                      className="h-5 text-[11px]"
                    >
                      {isSponsor ? '项目赞助' : isAdminGrant ? '后台发放' : isTrial ? '免费体验' : 'AI 订阅'}
                    </Chip>
                  </div>
                </div>
              </TableCell>
              <TableCell>
                <UserIdentityCell user={order.user} />
              </TableCell>
              <TableCell className="whitespace-nowrap text-right tabular-nums">
                <div className="font-semibold text-foreground">{money(order.amountFen)}</div>
                <div className="mt-0.5 text-xs text-default-500">{channelNames[order.channel] ?? order.channel}</div>
              </TableCell>
              <TableCell>
                <div className="min-w-[140px] max-w-[260px]">
                  <div className="truncate text-sm font-medium text-foreground" title={contentTitle}>{contentTitle}</div>
                  {noteText && (
                    <div className="mt-0.5 truncate text-xs text-default-500" title={noteText}>
                      {noteText}
                    </div>
                  )}
                </div>
              </TableCell>
              <TableCell className="whitespace-nowrap">
                <div className="flex flex-col items-start gap-1">
                  <Chip size="sm" variant="flat" color={displayStatus.color}>{displayStatus.label}</Chip>
                  {(xp || order.xorpayAoid) && (
                    <span
                      className="max-w-[150px] truncate font-mono text-[11px] text-default-500"
                      title={[xp?.label, order.xorpayAoid].filter(Boolean).join(' · ')}
                    >
                      {xp?.label ?? order.xorpayAoid}
                    </span>
                  )}
                </div>
              </TableCell>
              <TableCell className="whitespace-nowrap text-xs tabular-nums">
                <div className="text-default-700">{dateText(order.createdAt)}</div>
                {order.paidAt && (
                  <div className="mt-0.5 text-success">{isTrial ? '生效 ' : '到账 '}{dateText(order.paidAt)}</div>
                )}
              </TableCell>
              {actions ? [<TableCell key="actions" className="whitespace-nowrap">{actions(order)}</TableCell>] : []}
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
