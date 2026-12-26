'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import {
  IconArrowDown,
  IconDeviceDesktop,
  IconDeviceMobile,
  IconDownload,
  IconExternalLink,
} from '@tabler/icons-react'
import { apiRequest, useAPI } from '@/lib/hooks/useSWR'
import { useAuthStore } from '@/lib/store/auth'
import { useClientReady } from '@/lib/hooks/useClientReady'
import { SupportContactCard } from '@/app/components/SupportContactCard'
import toast from 'react-hot-toast'
import { AiDeviceShowcase, AiFeatureIconsLegend } from './components/AiDeviceShowcase'
import { AiFeatureExamples } from './components/AiFeatureExamples'
import { AiSubscriptionSidebar } from './components/AiSubscriptionSidebar'
import { AiOrdersSection } from './components/AiOrdersSection'
import {
  DEFAULT_PLANS,
  type AiEntitlement,
  type BillingChannels,
  type UserOrder,
} from './types'

export default function AiPage() {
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
  const [currentAiPath, setCurrentAiPath] = useState('/ai')
  const [justSynced, setJustSynced] = useState(false)
  const [activeOrder, setActiveOrder] = useState<UserOrder | null>(null)
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(false)
  const [redeemCode, setRedeemCode] = useState('')
  const [payerNote, setPayerNote] = useState('')
  const [copiedOrder, setCopiedOrder] = useState<string | null>(null)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    const search = window.location.search
    if (search) setCurrentAiPath(`/ai${search}`)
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
      await Promise.all([mutateEntitlement(), mutateOrders()])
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

  function handleSelectPendingOrder(order: UserOrder) {
    setActiveOrder(order)
    setPayerNote(order.payerNote ?? '')
    if (order.channel !== 'MANUAL_QR') void refreshOrder(order.orderNo)
    document.getElementById('subscribe')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  return (
    <main className="min-h-dvh pb-16 pt-6 sm:pt-8">
      <div className="app-container space-y-6">
        {/* Compact Editorial Hero Header */}
        <header className="flex flex-col gap-4 border-b border-default-200/70 pb-6 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-2xl space-y-2.5">
            <div className="page-kicker">KEYTAO AI · 键道输入法原生智能助手</div>
            <h1 className="text-balance text-2xl font-bold tracking-tight text-foreground sm:text-3xl lg:text-[2.2rem] lg:leading-[1.15]">
              打字时直接完成联想、纠错、润色与边输边译
            </h1>
            <p className="max-w-xl text-sm leading-relaxed text-default-600">
              深度集成于 KeyTao 桌面端（macOS / Windows / Linux）与移动端（iOS / Android）输入法。
              不用切出聊天框或编辑器，按一次快捷键或点一下键盘胶囊即可原地替换。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href="#pc-showcase"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-default-200/90 bg-content1 px-3 text-xs font-medium text-default-700 transition-colors hover:border-default-400 hover:bg-content2 hover:text-foreground active:scale-[0.98]"
            >
              <IconDeviceDesktop className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              PC 示例
            </a>
            <a
              href="#mobile-showcase"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-default-200/90 bg-content1 px-3 text-xs font-medium text-default-700 transition-colors hover:border-default-400 hover:bg-content2 hover:text-foreground active:scale-[0.98]"
            >
              <IconDeviceMobile className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              移动端示例
            </a>
            <a
              href="#subscribe"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-95 active:scale-[0.98] lg:hidden"
            >
              订阅与额度
              <IconArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
            <Link
              href="/install"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-default-200/90 bg-content1 px-3 text-xs font-medium text-default-700 transition-colors hover:border-default-400 hover:bg-content2 hover:text-foreground active:scale-[0.98]"
            >
              <IconDownload className="h-3.5 w-3.5" aria-hidden="true" />
              安装客户端
            </Link>
            <a
              href="keytao://ime/billing-return"
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-all active:scale-[0.98] ${
                fromApp || justSynced
                  ? 'bg-primary text-primary-foreground shadow-sm hover:opacity-95'
                  : 'border border-primary/30 bg-primary/10 text-primary hover:bg-primary/16'
              }`}
            >
              {justSynced ? '返回 KeyTao App 同步额度' : '返回 App'}
              <IconExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </div>
        </header>

        {/* Main 2-Column Layout: Left Visual Showcase + Examples | Right Sticky Subscription Side */}
        <div className="grid grid-cols-1 items-start gap-7 lg:grid-cols-[minmax(0,1fr)_390px] xl:grid-cols-[minmax(0,1fr)_410px]">
          {/* Left Main Content */}
          <div className="min-w-0 space-y-8">
            <AiFeatureIconsLegend />
            <AiDeviceShowcase />
            <AiFeatureExamples />

            {loggedIn && (
              <AiOrdersSection
                orders={ordersData?.orders}
                ordersLoading={ordersLoading}
                copiedOrder={copiedOrder}
                onRefreshOrders={() => { void mutateOrders() }}
                onSelectOrder={handleSelectPendingOrder}
                onCopyText={copyText}
              />
            )}

            <SupportContactCard orderNo={activeOrder?.orderNo} accountHint={user?.name} />
          </div>

          {/* Right Sticky Subscription Side */}
          <AiSubscriptionSidebar
            isClientReady={isClientReady}
            loggedIn={loggedIn}
            user={user}
            currentAiPath={currentAiPath}
            entitlement={entitlement}
            entitlementLoading={entitlementLoading}
            channels={channels}
            plans={plans}
            selectedTier={selectedTier}
            setSelectedTier={setSelectedTier}
            selectedPlan={selectedPlan}
            yearly={yearly}
            setYearly={setYearly}
            activeOrder={activeOrder}
            setActiveOrder={setActiveOrder}
            busy={busy}
            checking={checking}
            redeemCode={redeemCode}
            setRedeemCode={setRedeemCode}
            payerNote={payerNote}
            setPayerNote={setPayerNote}
            copiedOrder={copiedOrder}
            onClaimTrial={handleClaimTrial}
            onRefreshAll={() => { void mutateEntitlement(); void mutateOrders() }}
            onCheckout={handleCheckout}
            onRefreshOrder={(orderNo) => { void refreshOrder(orderNo) }}
            onRedeem={handleRedeem}
            onSubmitNote={handleSubmitNote}
            onCopyText={copyText}
          />
        </div>
      </div>
    </main>
  )
}
