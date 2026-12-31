'use client'

import { useEffect, useRef } from 'react'
import Link from 'next/link'
import { Button, Chip, Divider, Input, Spinner } from '@/lib/heroui-compat'
import {
  IconBrandAlipay,
  IconBrandWechat,
  IconCheck,
  IconCopy,
  IconCrown,
  IconGift,
  IconRefresh,
  IconUser,
} from '@tabler/icons-react'
import { publicCloudLimitsForTier } from '@/lib/cloudLimitsData'
import { QrCodeBox } from '@/app/components/QrCodeBox'
import { AiQuotaSummary } from '@/app/components/AiQuotaSummary'
import {
  formatDate,
  formatPrice,
  ORDER_STATUS_META,
  TIER_TAGLINES,
  TIER_TITLES,
  XORPAY_STATUS_META,
  type AiEntitlement,
  type AiPlan,
  type BillingChannels,
  type UserOrder,
} from '../types'

interface AuthUser {
  id: number | string
  name: string
  nickname?: string | null
}

interface AiSubscriptionSidebarProps {
  isClientReady: boolean
  loggedIn: boolean
  user: AuthUser | null
  currentAiPath: string
  entitlement: AiEntitlement | undefined
  entitlementLoading: boolean
  channels: BillingChannels | undefined
  plans: AiPlan[]
  selectedTier: 'lite' | 'pro' | 'max'
  setSelectedTier: (tier: 'lite' | 'pro' | 'max') => void
  selectedPlan: AiPlan | undefined
  yearly: boolean
  setYearly: (yearly: boolean) => void
  activeOrder: UserOrder | null
  setActiveOrder: (order: UserOrder | null) => void
  busy: boolean
  checking: boolean
  redeemCode: string
  setRedeemCode: (value: string) => void
  payerNote: string
  setPayerNote: (value: string) => void
  copiedOrder: string | null
  onClaimTrial: () => void
  onRefreshAll: () => void
  onCheckout: (channel: 'XORPAY_WECHAT' | 'XORPAY_ALIPAY' | 'MANUAL_QR') => void
  onRefreshOrder: (orderNo: string) => void
  onRedeem: (e: React.FormEvent) => void
  onSubmitNote: (e: React.FormEvent) => void
  onCopyText: (text: string) => void
}

export function AiSubscriptionSidebar({
  isClientReady,
  loggedIn,
  user,
  currentAiPath,
  entitlement,
  entitlementLoading,
  channels,
  plans,
  selectedTier,
  setSelectedTier,
  selectedPlan,
  yearly,
  setYearly,
  activeOrder,
  setActiveOrder,
  busy,
  checking,
  redeemCode,
  setRedeemCode,
  payerNote,
  setPayerNote,
  copiedOrder,
  onClaimTrial,
  onRefreshAll,
  onCheckout,
  onRefreshOrder,
  onRedeem,
  onSubmitNote,
  onCopyText,
}: AiSubscriptionSidebarProps) {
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
      ? `试用中 · 剩 ${entitlement.daysRemaining} 天`
      : entitlement.status === 'ACTIVE'
        ? `${TIER_TITLES[entitlement.tier] ?? entitlement.planName ?? 'AI 会员'}`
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

  const activeOrderRef = useRef<HTMLDivElement | null>(null)
  const activeOrderNo = activeOrder?.orderNo ?? null

  useEffect(() => {
    if (!activeOrderNo || !activeOrderRef.current) return
    activeOrderRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [activeOrderNo])

  return (
    <aside
      id="subscribe"
      aria-label="KeyTao AI 订阅与额度面板"
      className="flex flex-col gap-4 lg:self-start"
    >
      {/* 1. Account & Current Quota Card */}
      <section className="surface-panel shrink-0 rounded-2xl p-4 sm:p-5">
        {!isClientReady ? (
          <div className="flex justify-center py-6">
            <Spinner size="sm" label="加载账户信息…" />
          </div>
        ) : !loggedIn ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <IconCrown className="h-4 w-4 text-primary" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-foreground">登录开启 AI 试用与订阅</h2>
              </div>
              <Chip size="sm" color="primary" variant="flat" className="h-5 text-[11px]">
                新用户 3 天免费
              </Chip>
            </div>
            <p className="text-xs leading-relaxed text-default-600">
              登录后可查看实时剩余额度、领取 3 天免费体验，扫码开通与卡密兑换都会自动同步到所有已登录客户端。
            </p>
            <div className="grid grid-cols-2 gap-2 pt-0.5">
              <Link
                href={`/login?redirect=${encodeURIComponent(currentAiPath)}`}
                className="inline-flex h-9 w-full items-center justify-center rounded-xl bg-primary px-3 text-xs font-semibold text-primary-foreground shadow-sm transition-all hover:opacity-95 active:scale-[0.98]"
              >
                立即登录
              </Link>
              <Link
                href={`/register?redirect=${encodeURIComponent(currentAiPath)}`}
                className="inline-flex h-9 w-full items-center justify-center rounded-xl border border-default-200 bg-background px-3 text-xs font-semibold text-foreground transition-colors hover:border-default-400 hover:bg-content2 active:scale-[0.98]"
              >
                注册账号
              </Link>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <IconCrown className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                  <span className="text-sm font-semibold text-foreground">当前计划</span>
                  <Chip color={planBadgeColor} variant="flat" size="sm" className="h-5 text-[11px]">
                    {planBadgeText}
                  </Chip>
                </div>
                {user && (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-default-500">
                    <span className="inline-flex items-center gap-1">
                      <IconUser className="h-3 w-3" aria-hidden="true" />
                      {user.nickname && user.nickname !== user.name
                        ? `${user.nickname} (@${user.name})`
                        : user.name}{' '}
                      · #{user.id}
                    </span>
                    {hasActivePlan && entitlement?.expiresAt && (
                      <span>到期：{formatDate(entitlement.expiresAt)}</span>
                    )}
                  </div>
                )}
              </div>
              <Button
                size="sm"
                variant="flat"
                isIconOnly
                aria-label="刷新额度"
                onPress={onRefreshAll}
                className="h-8 w-8 shrink-0"
              >
                <IconRefresh className="h-3.5 w-3.5" />
              </Button>
            </div>

            {entitlement?.canClaimTrial && (
              <Button
                color="primary"
                size="sm"
                isLoading={busy}
                onPress={onClaimTrial}
                className="h-auto min-h-9 w-full whitespace-normal py-2 text-center leading-snug"
              >
                免费开启 {entitlement.trialDays} 天试用（{entitlement.trialPredictTotal} 次联想 + {entitlement.trialTransformTotal} 次润色）
              </Button>
            )}

            {entitlementLoading ? (
              <div className="py-2"><Spinner size="sm" label="读取 AI 用量…" /></div>
            ) : entitlement && (hasActivePlan || hasBonusHistory) ? (
              <div className="space-y-2">
                {!hasActivePlan && (
                  <p className="text-[11px] leading-relaxed text-default-500">
                    {entitlement.canClaimTrial
                      ? `当前未订阅，可免费开启 ${entitlement.trialDays} 天试用；下方已汇总当前可用单次额度。`
                      : entitlement.status === 'EXPIRED'
                        ? '原订阅计划已到期，当前可继续使用剩余单次额度包。'
                        : entitlement.hasUsedTrial || entitlement.trialExpired
                          ? `当前未订阅（已试用过 ${entitlement.trialDays ?? 3} 天），当前可继续使用单次额度包。`
                          : '当前未订阅，正在使用单次额度包。'}
                  </p>
                )}
                <AiQuotaSummary status={entitlement.status} usage={entitlement.usage} />
              </div>
            ) : (
              <p className="text-xs leading-relaxed text-default-500">
                {entitlement?.canClaimTrial
                  ? `新用户可免费领取 ${entitlement.trialDays} 天试用，或直接在下方选择方案扫码开通。`
                  : entitlement?.status === 'EXPIRED'
                    ? '原订阅计划已到期，续费后立即恢复使用（App 自动同步）。'
                    : entitlement?.hasUsedTrial || entitlement?.trialExpired
                      ? `尚未开通 AI 订阅（已试用过 ${entitlement?.trialDays ?? 3} 天），下方扫码开通即刻生效。`
                      : '尚未开通 AI 订阅，下方选择方案扫码开通后即可使用。'}
              </p>
            )}
          </div>
        )}
      </section>

      {/* 2. Plan Selector + Instant Checkout / Active QR Order */}
      <section className="control-island shrink-0 rounded-2xl p-4 sm:p-5">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-foreground">额度方案</h2>
              <p className="text-[11px] text-default-500">一次性购买，不自动续费；用量或周期用完即停，按需再买</p>
            </div>
            <div
              role="group"
              aria-label="计费周期"
              className="inline-flex rounded-lg border border-default-200 bg-background p-0.5"
            >
              <button
                type="button"
                aria-pressed={!yearly}
                onClick={() => setYearly(false)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  !yearly ? 'bg-primary text-primary-foreground' : 'text-default-600 hover:text-foreground'
                }`}
              >
                月付
              </button>
              <button
                type="button"
                aria-pressed={yearly}
                onClick={() => setYearly(true)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  yearly ? 'bg-primary text-primary-foreground' : 'text-default-600 hover:text-foreground'
                }`}
              >
                年付省 32%
              </button>
            </div>
          </div>

          {/* Vertical Plan Cards optimized for Side Dock */}
          <div className="space-y-2.5">
            {plans.map(plan => {
              const selected = plan.tier === selectedTier
              const cloud = plan.cloudLimits ?? publicCloudLimitsForTier(plan.tier)
              return (
                <button
                  key={plan.slug}
                  type="button"
                  disabled={busy || activeOrder?.status === 'PENDING'}
                  onClick={() => setSelectedTier(plan.tier)}
                  aria-pressed={selected}
                  className={`flex w-full flex-col gap-1.5 rounded-xl border p-3.5 text-left transition-all disabled:opacity-60 ${
                    selected
                      ? 'border-primary bg-primary/8 ring-1 ring-primary shadow-[0_6px_20px_-10px_color-mix(in_oklab,var(--accent)_45%,transparent)]'
                      : 'border-default-200 bg-background/75 hover:border-default-400'
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-semibold text-foreground">
                        {TIER_TITLES[plan.tier] ?? plan.name}
                      </span>
                      {plan.tier === 'pro' && (
                        <Chip size="sm" color="primary" variant="flat" className="h-4.5 px-1.5 text-[10px]">
                          推荐
                        </Chip>
                      )}
                    </div>
                    <div className="flex items-baseline gap-0.5 tabular-nums">
                      <span className="font-mono text-xl font-bold text-foreground">¥{formatPrice(plan.priceFen)}</span>
                      <span className="text-[11px] text-default-500">/{yearly ? '年' : '月'}</span>
                    </div>
                  </div>
                  <p className="text-[11px] text-default-500">{TIER_TAGLINES[plan.tier]}</p>
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 pt-0.5 text-[11px] text-default-600 tabular-nums">
                    <span>
                      联想 <strong className="font-semibold text-foreground">{plan.dailyPredictLimit.toLocaleString('zh-CN')}</strong>/日 · {plan.monthlyPredictLimit.toLocaleString('zh-CN')}/月
                    </span>
                    <span>
                      润色翻译 <strong className="font-semibold text-foreground">{plan.dailyTransformLimit.toLocaleString('zh-CN')}</strong>/日 · {plan.monthlyTransformLimit.toLocaleString('zh-CN')}/月
                    </span>
                  </div>
                  <div className="text-[11px] text-default-600 tabular-nums">
                    云同步：主题 {cloud.themes} · 键盘 {cloud.keyboards} · 方案 {cloud.schemes}
                  </div>
                </button>
              )
            })}
          </div>

          <Divider />

          {/* Active Payment QR Panel OR Checkout Buttons */}
          {activeOrder ? (
            <div ref={activeOrderRef} className="space-y-3.5 rounded-xl border border-default-200 bg-background/90 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-semibold text-foreground">
                    订单 <code className="font-mono">{activeOrder.orderNo}</code>
                  </span>
                  <Chip size="sm" variant="flat" color={ORDER_STATUS_META[activeOrder.status]?.color ?? 'default'} className="h-5 text-[10.5px]">
                    {ORDER_STATUS_META[activeOrder.status]?.label ?? activeOrder.status}
                  </Chip>
                  {activeOrder.xorpayStatus && (
                    <Chip size="sm" variant="flat" color={XORPAY_STATUS_META[activeOrder.xorpayStatus]?.color ?? 'default'} className="h-5 text-[10.5px]">
                      {XORPAY_STATUS_META[activeOrder.xorpayStatus]?.label ?? activeOrder.xorpayStatus}
                    </Chip>
                  )}
                </div>
                <span className="font-mono text-base font-bold text-primary">
                  ¥{formatPrice(activeOrder.amountFen)}
                </span>
              </div>

              {activeOrder.status === 'PENDING' && (
                <div className="flex flex-col items-center gap-3 py-1">
                  {activeOrder.qrCodeUrl && (activeOrder.channel === 'XORPAY_WECHAT' || activeOrder.channel === 'XORPAY_ALIPAY') ? (
                    <>
                      <QrCodeBox
                        value={activeOrder.qrCodeUrl}
                        size={196}
                        alt={activeOrder.channel === 'XORPAY_ALIPAY' ? '支付宝扫码支付' : '微信扫码支付'}
                      />
                      <p className="text-center text-xs leading-relaxed text-default-600">
                        请使用
                        <span className="font-semibold text-foreground">
                          {activeOrder.channel === 'XORPAY_ALIPAY' ? ' 支付宝 ' : ' 微信 '}
                        </span>
                        扫码支付，每 4 秒自动检测收款状态，到账后立即升级账户。
                      </p>
                      {activeOrder.xorpayAoid && (
                        <p className="font-mono text-[11px] text-default-400">
                          XorPay 交易号：{activeOrder.xorpayAoid}
                        </p>
                      )}
                    </>
                  ) : activeOrder.channel === 'MANUAL_QR' ? (
                    <div className="w-full space-y-3">
                      <div className="grid grid-cols-2 gap-2.5">
                        {(activeOrder.wechatQrUrl || channels?.manualQr.wechatQrUrl) && (
                          <div className="flex flex-col items-center gap-1.5">
                            <Chip color="success" variant="flat" size="sm" className="h-5 text-[10.5px]">微信收款码</Chip>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={activeOrder.wechatQrUrl || channels?.manualQr.wechatQrUrl}
                              alt="微信收款码"
                              className="aspect-square w-full max-w-36 rounded-xl border bg-white object-contain p-1.5 shadow-sm"
                            />
                          </div>
                        )}
                        {(activeOrder.alipayQrUrl || channels?.manualQr.alipayQrUrl) && (
                          <div className="flex flex-col items-center gap-1.5">
                            <Chip color="primary" variant="flat" size="sm" className="h-5 text-[10.5px]">支付宝收款码</Chip>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={activeOrder.alipayQrUrl || channels?.manualQr.alipayQrUrl}
                              alt="支付宝收款码"
                              className="aspect-square w-full max-w-36 rounded-xl border bg-white object-contain p-1.5 shadow-sm"
                            />
                          </div>
                        )}
                      </div>

                      {(() => {
                        const accountText = user ? `${user.name} (#${user.id})` : '您的登录账号'
                        const planText = selectedPlan
                          ? `${TIER_TITLES[selectedPlan.tier] ?? selectedPlan.name} ${yearly ? '年付' : '月付'}`
                          : (activeOrder.plan?.name ?? 'AI 订阅')
                        const fullRemark = `${accountText} + ${planText} + ${activeOrder.memo || activeOrder.orderNo}`
                        return (
                          <div className="space-y-2 rounded-xl border border-warning/60 bg-warning/10 p-3 text-center">
                            <p className="text-xs font-bold text-foreground">
                              付款备注请填写：账号 + 购买计划
                            </p>
                            <code className="block break-all rounded bg-background/85 px-2 py-1 font-mono text-[11px] text-primary">
                              {fullRemark}
                            </code>
                            <Button
                              size="sm"
                              color="primary"
                              className="w-full"
                              startContent={copiedOrder === fullRemark ? <IconCheck className="h-3.5 w-3.5" /> : <IconCopy className="h-3.5 w-3.5" />}
                              onPress={() => onCopyText(fullRemark)}
                            >
                              {copiedOrder === fullRemark ? '已复制完整备注' : '一键复制付款备注'}
                            </Button>
                            <p className="text-[11px] leading-relaxed text-default-600">
                              付款后在下方提交备注，或联系底部客服（微信 <span className="font-mono font-semibold text-foreground">reasink</span>）发截图立即开通。
                            </p>
                          </div>
                        )
                      })()}

                      <form onSubmit={onSubmitNote} className="flex flex-col gap-2">
                        <Input
                          size="sm"
                          label="付款备注（昵称 / 单号后四位）"
                          placeholder={activeOrder.payerNote || '提交后管理员核对开通'}
                          value={payerNote}
                          onValueChange={setPayerNote}
                          maxLength={200}
                        />
                        <Button type="submit" color="primary" size="sm" isLoading={busy} className="w-full">
                          {activeOrder.payerNote ? '更新付款备注' : '我已付款，提交核对备注'}
                        </Button>
                      </form>
                    </div>
                  ) : null}
                </div>
              )}

              {activeOrder.status === 'PAID' && (
                <div className="rounded-lg border border-success/30 bg-success/10 p-3 text-xs leading-relaxed text-success">
                  支付已确认到账！账户等级与额度已实时更新，回到 KeyTao App 即可继续使用。
                </div>
              )}

              <div className="flex flex-wrap items-center justify-center gap-1.5">
                {activeOrder.status === 'PENDING' && (
                  <Button
                    color="primary"
                    size="sm"
                    isLoading={checking}
                    startContent={<IconRefresh className="h-3.5 w-3.5" />}
                    onPress={() => onRefreshOrder(activeOrder.orderNo)}
                  >
                    刷新支付状态
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="bordered"
                  onPress={() => onCopyText(activeOrder.orderNo)}
                  startContent={copiedOrder === activeOrder.orderNo ? <IconCheck className="h-3.5 w-3.5" /> : <IconCopy className="h-3.5 w-3.5" />}
                >
                  {copiedOrder === activeOrder.orderNo ? '已复制' : '复制单号'}
                </Button>
                <Button
                  size="sm"
                  variant="light"
                  onPress={() => setActiveOrder(null)}
                >
                  重选方案
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {!loggedIn ? (
                <Link
                  href={`/login?redirect=${encodeURIComponent(currentAiPath)}`}
                  className="inline-flex h-10 w-full items-center justify-center rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:opacity-95 active:scale-[0.98]"
                >
                  登录后开通 {selectedPlan ? `${TIER_TITLES[selectedPlan.tier]} · ¥${formatPrice(selectedPlan.priceFen)}` : 'AI 套餐'}
                </Link>
              ) : (
                <div className="flex flex-col gap-2">
                  {channels?.xorpayWechat && (
                    <Button
                      color="success"
                      className="w-full font-semibold"
                      isLoading={busy}
                      startContent={<IconBrandWechat className="h-4 w-4" />}
                      onPress={() => onCheckout('XORPAY_WECHAT')}
                    >
                      微信扫码支付 ¥{selectedPlan ? formatPrice(selectedPlan.priceFen) : ''}
                    </Button>
                  )}
                  {channels?.xorpayAlipay && (
                    <Button
                      color="primary"
                      className="w-full font-semibold"
                      isLoading={busy}
                      startContent={<IconBrandAlipay className="h-4 w-4" />}
                      onPress={() => onCheckout('XORPAY_ALIPAY')}
                    >
                      支付宝扫码支付 ¥{selectedPlan ? formatPrice(selectedPlan.priceFen) : ''}
                    </Button>
                  )}
                  {channels?.manualQr?.enabled && (
                    <Button
                      color={!channels.xorpayWechat && !channels.xorpayAlipay ? 'primary' : 'default'}
                      variant={!channels.xorpayWechat && !channels.xorpayAlipay ? 'solid' : 'bordered'}
                      className="w-full font-medium"
                      isLoading={busy}
                      onPress={() => onCheckout('MANUAL_QR')}
                    >
                      微信 / 支付宝扫码付款 ¥{selectedPlan ? formatPrice(selectedPlan.priceFen) : ''}
                    </Button>
                  )}
                  {channels && !channels.xorpayWechat && !channels.xorpayAlipay && !channels.manualQr.enabled && (
                    <p className="text-xs leading-relaxed text-warning">
                      在线扫码支付通道暂未开启，可使用下方卡密激活，或联系页面底部客服开通。
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Compact Redeem Code Box */}
          <div className="border-t border-default-200/80 pt-3">
            <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <IconGift className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              卡密 / 兑换码激活
            </div>
            <form onSubmit={onRedeem} className="flex items-center gap-2">
              <Input
                size="sm"
                className="min-w-0 flex-1"
                placeholder="输入卡密 / 兑换码"
                value={redeemCode}
                onValueChange={setRedeemCode}
                isDisabled={!loggedIn || busy}
              />
              <Button type="submit" size="sm" color="primary" variant="flat" isDisabled={!loggedIn} isLoading={busy}>
                兑换
              </Button>
            </form>
          </div>
        </div>
      </section>
    </aside>
  )
}
