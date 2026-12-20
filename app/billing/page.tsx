'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Button, Card, CardBody, Chip, Divider, Input, Spinner } from '@/lib/heroui-compat'
import {
  IconBrandAlipay,
  IconBrandWechat,
  IconCheck,
  IconCopy,
  IconCrown,
  IconGift,
  IconReceipt,
  IconRefresh,
  IconSparkles,
  IconUser,
} from '@tabler/icons-react'
import { apiRequest, useAPI } from '@/lib/hooks/useSWR'
import { useAuthStore } from '@/lib/store/auth'
import { useClientReady } from '@/lib/hooks/useClientReady'
import { QrCodeBox } from '@/app/components/QrCodeBox'
import { SupportContactCard } from '@/app/components/SupportContactCard'
import toast from 'react-hot-toast'

interface AiPlan {
  slug: string
  tier: 'lite' | 'pro' | 'max'
  name: string
  billingCycle: 'monthly' | 'yearly'
  priceFen: number
  dailyPredictLimit: number
  monthlyPredictLimit: number
  dailyTransformLimit: number
  monthlyTransformLimit: number
}

interface BillingChannels {
  xorpayWechat: boolean
  xorpayAlipay: boolean
  lantuWechat: boolean
  lantuAlipay: boolean
  afdian: boolean
  manualQr: {
    enabled: boolean
    wechatQrUrl?: string
    alipayQrUrl?: string
    instructions?: string
  }
  redeemCode: boolean
}

interface AiEntitlement {
  isUnlimited: boolean
  tier: string
  planName: string | null
  status: string
  expiresAt: string | null
  daysRemaining: number
  canClaimTrial: boolean
  hasUsedTrial?: boolean
  trialClaimedAt?: string | null
  trialExpired?: boolean
  trialDays: number
  trialPredictTotal: number
  trialTransformTotal: number
  usage: {
    limits: { dailyPredict: number; dailyTransform: number; monthlyPredict: number; monthlyTransform: number }
    remaining: { dailyPredict: number; dailyTransform: number; monthlyPredict: number; monthlyTransform: number }
    bonus: {
      predict: number
      transform: number
      predictUsed?: number
      transformUsed?: number
      predictTotal?: number
      transformTotal?: number
    }
    resetAt: string
  }
  plans: AiPlan[]
  channels: BillingChannels
}

interface UserOrder {
  orderNo: string
  purpose?: string
  plan?: { slug: string; name: string } | null
  channel: string
  amountFen: number
  status: string
  qrCodeUrl?: string | null
  checkoutUrl?: string | null
  wechatQrUrl?: string | null
  alipayQrUrl?: string | null
  instructions?: string | null
  memo?: string | null
  payerNote?: string | null
  sponsorMessage?: string | null
  xorpayAoid?: string | null
  xorpayStatus?: string | null
  paidAt?: string | null
  createdAt: string
}

const DEFAULT_PLANS: AiPlan[] = [
  { slug: 'lite_monthly', tier: 'lite', name: 'Lite', billingCycle: 'monthly', priceFen: 600, dailyPredictLimit: 300, monthlyPredictLimit: 6000, dailyTransformLimit: 20, monthlyTransformLimit: 300 },
  { slug: 'lite_yearly', tier: 'lite', name: 'Lite', billingCycle: 'yearly', priceFen: 4900, dailyPredictLimit: 300, monthlyPredictLimit: 6000, dailyTransformLimit: 20, monthlyTransformLimit: 300 },
  { slug: 'pro_monthly', tier: 'pro', name: 'Pro', billingCycle: 'monthly', priceFen: 1200, dailyPredictLimit: 1200, monthlyPredictLimit: 25000, dailyTransformLimit: 80, monthlyTransformLimit: 1200 },
  { slug: 'pro_yearly', tier: 'pro', name: 'Pro', billingCycle: 'yearly', priceFen: 9900, dailyPredictLimit: 1200, monthlyPredictLimit: 25000, dailyTransformLimit: 80, monthlyTransformLimit: 1200 },
  { slug: 'max_monthly', tier: 'max', name: 'Max', billingCycle: 'monthly', priceFen: 2500, dailyPredictLimit: 3500, monthlyPredictLimit: 80000, dailyTransformLimit: 250, monthlyTransformLimit: 4000 },
  { slug: 'max_yearly', tier: 'max', name: 'Max', billingCycle: 'yearly', priceFen: 19900, dailyPredictLimit: 3500, monthlyPredictLimit: 80000, dailyTransformLimit: 250, monthlyTransformLimit: 4000 },
]

const TIER_TITLES: Record<string, string> = {
  lite: '轻享版 Lite',
  pro: '专业版 Pro',
  max: '旗舰版 Max',
}

const CHANNEL_LABELS: Record<string, string> = {
  XORPAY_WECHAT: '微信扫码 (XorPay)',
  XORPAY_ALIPAY: '支付宝扫码 (XorPay)',
  MANUAL_QR: '人工收款码',
  REDEEM_CODE: '卡密兑换',
  LANTU_WECHAT: '微信支付',
  LANTU_ALIPAY: '支付宝',
  AFDIAN: '爱发电',
  APPLE_IAP: 'Apple IAP',
  GOOGLE_PLAY: 'Google Play',
  ADMIN_GRANT: '后台发放',
}

const ORDER_STATUS_META: Record<string, { label: string; color: 'success' | 'warning' | 'danger' | 'default' }> = {
  PENDING: { label: '等待付款', color: 'warning' },
  PAID: { label: '已收款', color: 'success' },
  CANCELED: { label: '已取消', color: 'default' },
  FAILED: { label: '失败', color: 'danger' },
  REFUNDED: { label: '已退款', color: 'danger' },
}

const XORPAY_STATUS_META: Record<string, { label: string; color: 'success' | 'warning' | 'danger' | 'default' }> = {
  success: { label: 'XorPay 已回调收款', color: 'success' },
  payed: { label: 'XorPay 已收款', color: 'success' },
  new: { label: '等待扫码付款', color: 'warning' },
  expire: { label: '二维码已过期', color: 'default' },
  fee_error: { label: '通道余额不足', color: 'danger' },
}

function formatPrice(fen: number) {
  return (fen / 100).toFixed(fen % 100 === 0 ? 0 : 2)
}

function formatDate(value: string | null | undefined) {
  if (!value) return '—'
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}

function QuotaBar({ label, remaining, limit, used }: { label: string; remaining: number; limit: number; used?: number }) {
  const actualUsed = used ?? Math.max(0, limit - remaining)
  const ratio = limit > 0 ? Math.min(100, Math.max(0, (remaining / limit) * 100)) : 0
  const barColor = remaining === 0 ? 'bg-danger' : ratio <= 20 ? 'bg-warning' : 'bg-primary'
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
        <span className="text-default-500">{label}</span>
        <span className="flex items-baseline gap-1.5 font-mono">
          <span className={`font-semibold ${remaining === 0 ? 'text-danger' : 'text-foreground'}`}>
            剩 {remaining.toLocaleString('zh-CN')} / {limit.toLocaleString('zh-CN')}
          </span>
          <span className="text-[11px] text-default-400">
            已用 {actualUsed.toLocaleString('zh-CN')}
          </span>
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-default-200">
        <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${ratio}%` }} />
      </div>
    </div>
  )
}

export default function BillingPage() {
  const isClientReady = useClientReady()
  const user = useAuthStore(state => state.user)
  const token = useAuthStore(state => state.token)
  const loggedIn = isClientReady && Boolean(user && token)

  const { data: entitlement, isLoading: entitlementLoading, mutate: mutateEntitlement } = useAPI<AiEntitlement>(
    loggedIn ? '/api/ai/entitlement' : null,
  )
  const { data: ordersData, isLoading: ordersLoading, mutate: mutateOrders } = useAPI<{ orders: UserOrder[] }>(
    loggedIn ? '/api/billing/orders' : null,
  )
  const { data: publicChannels } = useAPI<{ channels: BillingChannels }>('/api/billing/channels')

  const [yearly, setYearly] = useState(false)
  const [selectedTier, setSelectedTier] = useState<'lite' | 'pro' | 'max'>('pro')
  const [fromApp, setFromApp] = useState(false)
  const [currentBillingPath, setCurrentBillingPath] = useState('/billing')
  const [justSynced, setJustSynced] = useState(false)
  const [activeOrder, setActiveOrder] = useState<UserOrder | null>(null)

  useEffect(() => {
    const search = window.location.search
    if (search) setCurrentBillingPath(`/billing${search}`)
    const params = new URLSearchParams(search)
    if (params.get('from') === 'app') setFromApp(true)
    const tierParam = params.get('tier')?.toLowerCase()
    if (tierParam === 'lite' || tierParam === 'pro' || tierParam === 'max') {
      setSelectedTier(tierParam)
    }
    const cycleParam = params.get('cycle')?.toLowerCase()
    if (cycleParam === 'yearly') setYearly(true)
    else if (cycleParam === 'monthly') setYearly(false)
  }, [])
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(false)
  const [redeemCode, setRedeemCode] = useState('')
  const [payerNote, setPayerNote] = useState('')
  const [copiedOrder, setCopiedOrder] = useState<string | null>(null)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const channels = entitlement?.channels ?? publicChannels?.channels
  const cycle = yearly ? 'yearly' : 'monthly'
  const plans = (entitlement?.plans?.length ? entitlement.plans : DEFAULT_PLANS).filter(p => p.billingCycle === cycle)
  const selectedPlan = plans.find(p => p.tier === selectedTier) ?? plans[0]

  const refreshOrder = useCallback(async (orderNo: string, silent = false) => {
    if (!silent) setChecking(true)
    try {
      const updated = await apiRequest<UserOrder>(`/api/billing/orders/${encodeURIComponent(orderNo)}`)
      setActiveOrder(current => (current?.orderNo === orderNo ? updated : current))
      if (updated.status === 'PAID') {
        setJustSynced(true)
        toast.success('付款成功，您的 AI 套餐已自动升级！')
        await Promise.all([mutateEntitlement(), mutateOrders()])
      } else if (updated.status === 'CANCELED') {
        await mutateOrders()
      } else if (!silent) {
        toast('暂未收到付款确认，如刚付款请几秒后再试')
      }
    } catch (error) {
      if (!silent) toast.error(error instanceof Error ? error.message : '查询订单状态失败')
    } finally {
      if (!silent) setChecking(false)
    }
  }, [mutateEntitlement, mutateOrders])

  useEffect(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current)
      pollRef.current = null
    }
    if (!activeOrder || activeOrder.status !== 'PENDING') return
    if (activeOrder.channel !== 'XORPAY_WECHAT' && activeOrder.channel !== 'XORPAY_ALIPAY') return
    const orderNo = activeOrder.orderNo
    pollRef.current = setInterval(() => {
      void refreshOrder(orderNo, true)
    }, 4000)
    return () => {
      if (pollRef.current) clearInterval(pollRef.current)
    }
  }, [activeOrder, refreshOrder])

  async function handleClaimTrial() {
    setBusy(true)
    try {
      await apiRequest('/api/ai/trial/claim', { method: 'POST' })
      toast.success('3 天免费试用已开启！')
      await mutateEntitlement()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '领取试用失败')
    } finally {
      setBusy(false)
    }
  }

  async function handleCheckout(channel: 'XORPAY_WECHAT' | 'XORPAY_ALIPAY' | 'MANUAL_QR') {
    if (!selectedPlan) return
    setBusy(true)
    try {
      const order = await apiRequest<UserOrder>('/api/billing/checkout', {
        method: 'POST',
        body: { planSlug: selectedPlan.slug, channel },
      })
      setActiveOrder(order)
      setPayerNote('')
      await mutateOrders()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '创建订单失败')
    } finally {
      setBusy(false)
    }
  }

  async function handleRedeem(e: React.FormEvent) {
    e.preventDefault()
    const code = redeemCode.trim()
    if (!code) {
      toast.error('请输入卡密 / 兑换码')
      return
    }
    setBusy(true)
    try {
      await apiRequest('/api/billing/redeem', { method: 'POST', body: { code } })
      setRedeemCode('')
      setJustSynced(true)
      toast.success('卡密兑换成功，套餐额度已生效！')
      await Promise.all([mutateEntitlement(), mutateOrders()])
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '兑换失败')
    } finally {
      setBusy(false)
    }
  }

  async function handleSubmitNote(e: React.FormEvent) {
    e.preventDefault()
    if (!activeOrder) return
    const note = payerNote.trim()
    if (!note) {
      toast.error('请填写付款备注')
      return
    }
    setBusy(true)
    try {
      await apiRequest(`/api/billing/orders/${encodeURIComponent(activeOrder.orderNo)}`, {
        method: 'PATCH',
        body: { payerNote: note },
      })
      toast.success('付款备注已提交，等待管理员核对开通')
      await mutateOrders()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '提交备注失败')
    } finally {
      setBusy(false)
    }
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedOrder(text)
      setTimeout(() => setCopiedOrder(cur => (cur === text ? null : cur)), 1800)
    } catch {
      // Ignore clipboard errors
    }
  }

  const hasActivePlan = Boolean(
    entitlement && (entitlement.status === 'ACTIVE' || entitlement.status === 'TRIAL'),
  )
  const bonusPredict = entitlement?.usage.bonus.predict ?? 0
  const bonusTransform = entitlement?.usage.bonus.transform ?? 0
  const bonusPredictUsed = entitlement?.usage.bonus.predictUsed ?? 0
  const bonusTransformUsed = entitlement?.usage.bonus.transformUsed ?? 0
  const bonusPredictTotal = entitlement?.usage.bonus.predictTotal ?? (bonusPredict + bonusPredictUsed)
  const bonusTransformTotal = entitlement?.usage.bonus.transformTotal ?? (bonusTransform + bonusTransformUsed)
  const hasBonusQuota = bonusPredict > 0 || bonusTransform > 0
  const hasBonusHistory = bonusPredictTotal > 0 || bonusTransformTotal > 0

  const planBadgeText = !entitlement
    ? '未订阅'
    : entitlement.status === 'TRIAL'
      ? `试用中 · 剩余 ${entitlement.daysRemaining} 天`
      : entitlement.status === 'ACTIVE'
        ? `${TIER_TITLES[entitlement.tier] ?? entitlement.planName ?? 'AI 会员'} · 已订阅`
        : hasBonusQuota
          ? '单次额度包'
          : entitlement.status === 'EXPIRED'
            ? '订阅已到期'
            : '未订阅'

  const planBadgeColor: 'primary' | 'warning' | 'default' = entitlement?.status === 'ACTIVE'
    || entitlement?.status === 'TRIAL'
    || hasBonusQuota
    ? 'primary'
    : entitlement?.status === 'EXPIRED'
      ? 'warning'
      : 'default'

  return (
    <main className="min-h-screen bg-background">
      <div className="mx-auto flex max-w-4xl flex-col gap-6 px-4 py-8 sm:px-6">
        {/* Header */}
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <IconSparkles className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-2xl font-bold text-foreground sm:text-3xl">KeyTao AI 订阅与订单中心</h1>
                <p className="text-xs text-default-500 sm:text-sm">
                  云端智能联想、上下文纠错、文本润色与翻译 · 所有订单直接绑定您的 KeyTao 账户
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {loggedIn && user && (
                <Chip
                  variant="flat"
                  color="primary"
                  startContent={<IconUser className="h-3.5 w-3.5" />}
                >
                  {user.nickname && user.nickname !== user.name
                    ? `${user.nickname} (@${user.name})`
                    : user.name}{' '}
                  · #{user.id}
                </Chip>
              )}
              <Button
                as="a"
                href="keytao://ime/billing-return"
                size="sm"
                color={fromApp || justSynced ? 'primary' : 'default'}
                variant={fromApp || justSynced ? 'solid' : 'flat'}
              >
                {justSynced ? '返回 KeyTao App 同步额度' : '返回 KeyTao App'}
              </Button>
            </div>
          </div>
        </div>

        {/* Auth Gate or Account Quota */}
        {!isClientReady ? (
          <div className="flex justify-center py-10"><Spinner label="加载账户信息…" /></div>
        ) : !loggedIn ? (
          <Card className="border border-primary/30 bg-primary/5">
            <CardBody className="flex flex-col items-start justify-between gap-4 p-6 sm:flex-row sm:items-center">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-foreground">请先登录 KeyTao 账号</h2>
                <p className="text-sm text-default-600">
                  登录后可查看实时剩余用量、领取 3 天免费试用，所有扫码升级与卡密兑换都会自动绑定到您的账号。
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <Button as={Link} href={`/login?redirect=${encodeURIComponent(currentBillingPath)}`} color="primary">
                  立即登录
                </Button>
                <Button as={Link} href={`/register?redirect=${encodeURIComponent(currentBillingPath)}`} variant="bordered">
                  注册账号
                </Button>
              </div>
            </CardBody>
          </Card>
        ) : (
          <Card className="border border-default-200 bg-content1">
            <CardBody className="space-y-4 p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <IconCrown className="h-5 w-5 text-primary" />
                  <span className="text-base font-semibold text-foreground">当前计划</span>
                  <Chip color={planBadgeColor} variant="flat" size="sm">
                    {planBadgeText}
                  </Chip>
                  {hasActivePlan && entitlement?.expiresAt && (
                    <span className="text-xs text-default-500">到期：{formatDate(entitlement.expiresAt)}</span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {entitlement?.canClaimTrial && (
                    <Button color="primary" size="sm" isLoading={busy} onPress={handleClaimTrial}>
                      免费开启 {entitlement.trialDays} 天试用（{entitlement.trialPredictTotal} 次联想 + {entitlement.trialTransformTotal} 次润色）
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="flat"
                    startContent={<IconRefresh className="h-4 w-4" />}
                    onPress={() => { void mutateEntitlement(); void mutateOrders() }}
                  >
                    刷新额度
                  </Button>
                </div>
              </div>

              {entitlementLoading ? (
                <div className="py-4"><Spinner size="sm" label="读取 AI 用量…" /></div>
              ) : entitlement && (entitlement.status === 'ACTIVE' || entitlement.status === 'TRIAL') ? (
                <div className="grid grid-cols-1 gap-4 pt-1 sm:grid-cols-2">
                  <div className="space-y-2.5 rounded-xl border border-default-200/70 bg-background/60 p-4">
                    <div className="text-xs font-semibold text-default-500">今日剩余额度</div>
                    <QuotaBar
                      label="云端联想"
                      remaining={entitlement.usage.remaining.dailyPredict}
                      limit={entitlement.usage.limits.dailyPredict}
                    />
                    <QuotaBar
                      label="润色与翻译"
                      remaining={entitlement.usage.remaining.dailyTransform}
                      limit={entitlement.usage.limits.dailyTransform}
                    />
                  </div>
                  <div className="space-y-2.5 rounded-xl border border-default-200/70 bg-background/60 p-4">
                    <div className="text-xs font-semibold text-default-500">
                      {entitlement.status === 'TRIAL' ? '试用总量剩余' : '本月剩余额度'}
                    </div>
                    <QuotaBar
                      label="云端联想"
                      remaining={entitlement.usage.remaining.monthlyPredict}
                      limit={entitlement.usage.limits.monthlyPredict}
                    />
                    <QuotaBar
                      label="润色与翻译"
                      remaining={entitlement.usage.remaining.monthlyTransform}
                      limit={entitlement.usage.limits.monthlyTransform}
                    />
                  </div>
                </div>
              ) : !hasBonusHistory ? (
                <p className="text-sm text-default-500">
                  {entitlement?.canClaimTrial
                    ? `当前未订阅。新用户可免费领取 ${entitlement.trialDays} 天试用，也可以直接在下方选择套餐扫码开通。`
                    : entitlement?.status === 'EXPIRED'
                      ? '原订阅计划已到期，选择下方方案续费后即可恢复使用（App 内也会自动同步）。'
                      : entitlement?.hasUsedTrial || entitlement?.trialExpired
                        ? `当前账号尚未开通 AI 订阅（已试用过 ${entitlement?.trialDays ?? 3} 天），选择下方方案扫码开通后即可继续使用（App 内也会自动同步）。`
                        : '当前尚未开通 AI 订阅，选择下方方案扫码开通后即可立即使用（App 内也会自动同步）。'}
                </p>
              ) : null}

              {entitlement && hasBonusHistory && (
                <div className="space-y-3 rounded-xl border border-default-200/70 bg-background/60 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-default-600">单次额度包（长期有效）</span>
                    <span className="text-default-400">
                      {hasActivePlan ? '周期额度用完后自动扣减' : '未订阅时直接使用，无到期日限制'}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    {bonusPredictTotal > 0 && (
                      <QuotaBar
                        label="云端联想"
                        remaining={bonusPredict}
                        limit={bonusPredictTotal}
                        used={bonusPredictUsed}
                      />
                    )}
                    {bonusTransformTotal > 0 && (
                      <QuotaBar
                        label="润色与翻译"
                        remaining={bonusTransform}
                        limit={bonusTransformTotal}
                        used={bonusTransformUsed}
                      />
                    )}
                  </div>
                </div>
              )}
            </CardBody>
          </Card>
        )}

        {/* Plan Selection + XorPay QR Checkout */}
        <section className="space-y-4 rounded-2xl border border-default-200 bg-content1 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-foreground">选择订阅方案</h2>
              <p className="text-xs text-default-500">付款成功后自动绑定当前账号生效，重启或切回 KeyTao App 即刻同步</p>
            </div>
            <div className="inline-flex rounded-lg border border-default-200 bg-background p-1">
              <button
                type="button"
                onClick={() => setYearly(false)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${!yearly ? 'bg-primary text-primary-foreground' : 'text-default-600 hover:text-foreground'}`}
              >
                月付
              </button>
              <button
                type="button"
                onClick={() => setYearly(true)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${yearly ? 'bg-primary text-primary-foreground' : 'text-default-600 hover:text-foreground'}`}
              >
                年付省 32%
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {plans.map(plan => {
              const selected = plan.tier === selectedTier
              return (
                <button
                  key={plan.slug}
                  type="button"
                  disabled={busy || activeOrder?.status === 'PENDING'}
                  onClick={() => setSelectedTier(plan.tier)}
                  className={`flex flex-col items-start gap-2 rounded-xl border p-4 text-left transition-all ${
                    selected
                      ? 'border-primary bg-primary/5 ring-1 ring-primary'
                      : 'border-default-200 bg-background/60 hover:border-default-400'
                  } disabled:opacity-60`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">{TIER_TITLES[plan.tier] ?? plan.name}</span>
                    {plan.tier === 'pro' && (
                      <Chip size="sm" color="primary" variant="flat" className="h-5 text-[11px]">推荐</Chip>
                    )}
                  </div>
                  <div className="flex items-baseline gap-1">
                    <span className="font-mono text-2xl font-bold text-foreground">¥{formatPrice(plan.priceFen)}</span>
                    <span className="text-xs text-default-500">/{yearly ? '年' : '月'}</span>
                  </div>
                  <div className="space-y-0.5 text-xs text-default-500">
                    <p>联想：{plan.dailyPredictLimit.toLocaleString('zh-CN')} 次/日 · {plan.monthlyPredictLimit.toLocaleString('zh-CN')} 次/月</p>
                    <p>润色：{plan.dailyTransformLimit.toLocaleString('zh-CN')} 次/日 · {plan.monthlyTransformLimit.toLocaleString('zh-CN')} 次/月</p>
                  </div>
                </button>
              )
            })}
          </div>

          <Divider />

          {/* Active Payment QR Panel OR Checkout Buttons */}
          {activeOrder ? (
            <div className="space-y-4 rounded-xl border border-default-200 bg-background/80 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-foreground">
                    订单 <code className="font-mono text-sm">{activeOrder.orderNo}</code>
                  </span>
                  <Chip size="sm" variant="flat" color={ORDER_STATUS_META[activeOrder.status]?.color ?? 'default'}>
                    {ORDER_STATUS_META[activeOrder.status]?.label ?? activeOrder.status}
                  </Chip>
                  {activeOrder.xorpayStatus && (
                    <Chip size="sm" variant="flat" color={XORPAY_STATUS_META[activeOrder.xorpayStatus]?.color ?? 'default'}>
                      {XORPAY_STATUS_META[activeOrder.xorpayStatus]?.label ?? activeOrder.xorpayStatus}
                    </Chip>
                  )}
                </div>
                <span className="font-mono text-lg font-bold text-primary">
                  应付 ¥{formatPrice(activeOrder.amountFen)}
                </span>
              </div>

              {activeOrder.status === 'PENDING' && (
                <div className="flex flex-col items-center gap-4 py-2">
                  {activeOrder.qrCodeUrl && (activeOrder.channel === 'XORPAY_WECHAT' || activeOrder.channel === 'XORPAY_ALIPAY') ? (
                    <>
                      <QrCodeBox
                        value={activeOrder.qrCodeUrl}
                        size={208}
                        alt={activeOrder.channel === 'XORPAY_ALIPAY' ? '支付宝扫码支付' : '微信扫码支付'}
                      />
                      <p className="text-center text-sm text-default-600">
                        请使用
                        <span className="font-semibold text-foreground">
                          {activeOrder.channel === 'XORPAY_ALIPAY' ? ' 支付宝 ' : ' 微信 '}
                        </span>
                        扫一扫完成支付，系统每 4 秒自动检测收款状态，支付成功后立即升级账户。
                      </p>
                      {activeOrder.xorpayAoid && (
                        <p className="font-mono text-xs text-default-400">
                          XorPay 交易号：{activeOrder.xorpayAoid}
                        </p>
                      )}
                    </>
                  ) : activeOrder.channel === 'MANUAL_QR' ? (
                    <div className="w-full space-y-4">
                      <div className="flex flex-wrap justify-center gap-6">
                        {(activeOrder.wechatQrUrl || channels?.manualQr.wechatQrUrl) && (
                          <div className="flex flex-col items-center gap-2">
                            <Chip color="success" variant="flat" size="sm">微信收款码</Chip>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={activeOrder.wechatQrUrl || channels?.manualQr.wechatQrUrl}
                              alt="微信收款码"
                              className="h-48 w-48 rounded-xl border bg-white object-contain p-2 shadow-sm"
                            />
                          </div>
                        )}
                        {(activeOrder.alipayQrUrl || channels?.manualQr.alipayQrUrl) && (
                          <div className="flex flex-col items-center gap-2">
                            <Chip color="primary" variant="flat" size="sm">支付宝收款码</Chip>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={activeOrder.alipayQrUrl || channels?.manualQr.alipayQrUrl}
                              alt="支付宝收款码"
                              className="h-48 w-48 rounded-xl border bg-white object-contain p-2 shadow-sm"
                            />
                          </div>
                        )}
                      </div>

                      {/* Large prominent payment memo instruction directly below QR codes */}
                      {(() => {
                        const accountText = user ? `${user.name} (#${user.id})` : '您的登录账号'
                        const planText = selectedPlan
                          ? `${TIER_TITLES[selectedPlan.tier] ?? selectedPlan.name} ${yearly ? '年付' : '月付'}`
                          : (activeOrder.plan?.name ?? 'AI 订阅')
                        const fullRemark = `${accountText} + ${planText} + ${activeOrder.memo || activeOrder.orderNo}`
                        return (
                          <div className="mx-auto max-w-xl space-y-2.5 rounded-xl border-2 border-warning/60 bg-warning/10 p-4 text-center">
                            <p className="text-base font-bold text-foreground sm:text-lg">
                              付款备注请务必填写：您的个人账号 + 购买计划
                            </p>
                            <p className="text-sm font-semibold text-primary">
                              推荐直接复制备注：<code className="rounded bg-background/80 px-2 py-0.5 font-mono">{fullRemark}</code>
                            </p>
                            <div className="flex flex-wrap justify-center gap-2 pt-0.5">
                              <Button
                                size="sm"
                                color="primary"
                                startContent={copiedOrder === fullRemark ? <IconCheck className="h-4 w-4" /> : <IconCopy className="h-4 w-4" />}
                                onPress={() => copyText(fullRemark)}
                              >
                                {copiedOrder === fullRemark ? '已复制完整备注' : '一键复制「账号 + 计划」备注'}
                              </Button>
                            </div>
                            <p className="text-xs leading-relaxed text-default-600">
                              为避免转账后找不到对应账号，请务必备注账号与套餐；付款后请在下方提交核对备注，或联系页面底部客服（默认微信 <span className="font-mono font-semibold text-foreground">reasink</span>，可切 QQ）发送<span className="font-semibold text-foreground">付款订单截图 + 个人账号</span>立即开通。
                            </p>
                          </div>
                        )
                      })()}

                      <form onSubmit={handleSubmitNote} className="mx-auto flex max-w-md flex-col gap-2">
                        <Input
                          label="付款备注（转账昵称 / 微信或支付宝单号后四位）"
                          placeholder={activeOrder.payerNote || '提交后管理员在后台一键确认并开通套餐'}
                          value={payerNote}
                          onValueChange={setPayerNote}
                          maxLength={200}
                        />
                        <Button type="submit" color="primary" size="sm" isLoading={busy}>
                          {activeOrder.payerNote ? '更新付款备注' : '我已付款，提交核对备注'}
                        </Button>
                      </form>
                    </div>
                  ) : null}
                </div>
              )}

              {activeOrder.status === 'PAID' && (
                <div className="rounded-lg border border-success/30 bg-success/10 p-4 text-sm text-success">
                  支付已确认到账！您的账户等级和额度已实时更新，回到 KeyTao App 即可继续使用。
                </div>
              )}

              <div className="flex flex-wrap items-center justify-center gap-2">
                {activeOrder.status === 'PENDING' && (
                  <Button
                    color="primary"
                    size="sm"
                    isLoading={checking}
                    startContent={<IconRefresh className="h-4 w-4" />}
                    onPress={() => refreshOrder(activeOrder.orderNo)}
                  >
                    我已付款，刷新状态
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="bordered"
                  onPress={() => copyText(activeOrder.orderNo)}
                  startContent={copiedOrder === activeOrder.orderNo ? <IconCheck className="h-4 w-4" /> : <IconCopy className="h-4 w-4" />}
                >
                  {copiedOrder === activeOrder.orderNo ? '已复制订单号' : '复制订单号'}
                </Button>
                <Button
                  size="sm"
                  variant="light"
                  onPress={() => setActiveOrder(null)}
                >
                  返回选择方案
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {!loggedIn ? (
                <p className="text-sm text-default-500">请先登录账号，再扫码付款升级。</p>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  {channels?.xorpayWechat && (
                    <Button
                      color="success"
                      isLoading={busy}
                      startContent={<IconBrandWechat className="h-4 w-4" />}
                      onPress={() => handleCheckout('XORPAY_WECHAT')}
                    >
                      微信扫码支付 ¥{selectedPlan ? formatPrice(selectedPlan.priceFen) : ''}
                    </Button>
                  )}
                  {channels?.xorpayAlipay && (
                    <Button
                      color="primary"
                      isLoading={busy}
                      startContent={<IconBrandAlipay className="h-4 w-4" />}
                      onPress={() => handleCheckout('XORPAY_ALIPAY')}
                    >
                      支付宝扫码支付 ¥{selectedPlan ? formatPrice(selectedPlan.priceFen) : ''}
                    </Button>
                  )}
                  {channels?.manualQr?.enabled && (
                    <Button
                      color={!channels.xorpayWechat && !channels.xorpayAlipay ? 'primary' : 'default'}
                      variant={!channels.xorpayWechat && !channels.xorpayAlipay ? 'solid' : 'bordered'}
                      isLoading={busy}
                      onPress={() => handleCheckout('MANUAL_QR')}
                    >
                      微信 / 支付宝扫码付款 ¥{selectedPlan ? formatPrice(selectedPlan.priceFen) : ''}
                    </Button>
                  )}
                  {channels && !channels.xorpayWechat && !channels.xorpayAlipay && !channels.manualQr.enabled && (
                    <p className="text-sm text-warning">
                      在线扫码支付通道尚未配置完成，您可使用下方卡密激活，或联系页面底部客服开通。
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Redemption Code / Card Key */}
        <section className="rounded-2xl border border-default-200 bg-content1 p-5 sm:p-6">
          <div className="flex items-center gap-2">
            <IconGift className="h-5 w-5 text-primary" />
            <h2 className="text-base font-semibold text-foreground">卡密 / 兑换码激活</h2>
          </div>
          <p className="mt-1 text-xs text-default-500">
            如已获得 KeyTao AI 兑换卡密，可直接在此绑定激活到当前登录账号。
          </p>
          <form onSubmit={handleRedeem} className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
            <Input
              className="flex-1"
              placeholder="请输入卡密 / 兑换码"
              value={redeemCode}
              onValueChange={setRedeemCode}
              isDisabled={!loggedIn || busy}
            />
            <Button type="submit" color="primary" isDisabled={!loggedIn} isLoading={busy}>
              立即兑换
            </Button>
          </form>
        </section>

        {/* User Order History */}
        {loggedIn && (
          <section id="orders" className="space-y-3 rounded-2xl border border-default-200 bg-content1 p-5 sm:p-6">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <IconReceipt className="h-5 w-5 text-primary" />
                <h2 className="text-base font-semibold text-foreground">我的订单记录</h2>
              </div>
              <Button size="sm" variant="light" startContent={<IconRefresh className="h-4 w-4" />} onPress={() => mutateOrders()}>
                刷新
              </Button>
            </div>
            {ordersLoading ? (
              <div className="py-6 text-center"><Spinner size="sm" label="加载订单…" /></div>
            ) : !ordersData?.orders?.length ? (
              <p className="py-4 text-center text-sm text-default-400">暂无订单记录</p>
            ) : (
              <div className="divide-y divide-default-100 rounded-xl border border-default-200/80">
                {ordersData.orders.map(order => {
                  const st = ORDER_STATUS_META[order.status] ?? { label: order.status, color: 'default' as const }
                  const xp = order.xorpayStatus ? XORPAY_STATUS_META[order.xorpayStatus] : null
                  const isSponsor = order.purpose === 'SPONSOR'
                  const isAdminGrant = order.purpose === 'ADMIN_GRANT' || order.channel === 'ADMIN_GRANT'
                  return (
                    <div key={order.orderNo} className="flex flex-col justify-between gap-2 p-4 sm:flex-row sm:items-center">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Chip
                            size="sm"
                            variant="flat"
                            color={isSponsor ? 'secondary' : isAdminGrant ? 'warning' : 'primary'}
                            className="h-5 text-[11px]"
                          >
                            {isSponsor ? '项目赞助' : isAdminGrant ? '后台发放' : 'AI 订阅'}
                          </Chip>
                          <span className="text-sm font-semibold text-foreground">
                            {isSponsor
                              ? '赞助键道项目'
                              : isAdminGrant
                                ? (order.plan?.name ? `后台发放 · ${order.plan.name}` : '后台额度 / 订阅调整')
                                : (order.plan?.name ? `KeyTao AI ${order.plan.name}` : 'AI 订阅')}
                          </span>
                          <span className="font-mono text-sm font-semibold text-primary">
                            ¥{formatPrice(order.amountFen)}
                          </span>
                          <Chip size="sm" variant="flat" color={st.color} className="h-5 text-[11px]">{st.label}</Chip>
                          {xp && (
                            <Chip size="sm" variant="flat" color={xp.color} className="h-5 text-[11px]">{xp.label}</Chip>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-default-500">
                          <span className="font-mono">订单号：{order.orderNo}</span>
                          <span>{CHANNEL_LABELS[order.channel] ?? order.channel}</span>
                          <span>下单：{formatDate(order.createdAt)}</span>
                          {order.paidAt && <span className="text-success">到账：{formatDate(order.paidAt)}</span>}
                        </div>
                        {order.sponsorMessage && (
                          <p className="text-xs text-default-400">留言：{order.sponsorMessage}</p>
                        )}
                        {isAdminGrant && order.payerNote && (
                          <p className="text-xs text-default-400">{order.payerNote}</p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {order.status === 'PENDING' && (
                          order.channel === 'XORPAY_WECHAT'
                          || order.channel === 'XORPAY_ALIPAY'
                          || order.channel === 'MANUAL_QR'
                        ) && (
                          <Button
                            size="sm"
                            variant="flat"
                            color="primary"
                            onPress={() => {
                              setActiveOrder(order)
                              setPayerNote(order.payerNote ?? '')
                              if (order.channel !== 'MANUAL_QR') void refreshOrder(order.orderNo)
                            }}
                          >
                            {order.channel === 'MANUAL_QR' ? '查看收款码 / 填备注' : '查单 / 继续支付'}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="light"
                          onPress={() => copyText(order.orderNo)}
                        >
                          {copiedOrder === order.orderNo ? '已复制' : '复制单号'}
                        </Button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        )}

        {/* Customer Support Contact */}
        <SupportContactCard orderNo={activeOrder?.orderNo} accountHint={user?.name} />
      </div>
    </main>
  )
}
