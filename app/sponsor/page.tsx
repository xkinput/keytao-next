'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Image from 'next/image'
import NextLink from 'next/link'
import { Button, Link, Chip, Spinner, Input, Divider } from '@/lib/heroui-compat'
import {
  IconCoffee,
  IconHeart,
  IconExternalLink,
  IconBrandGithubFilled,
  IconBrandWechat,
  IconBrandAlipay,
  IconUser,
  IconRefresh,
  IconCheck,
  IconCopy,
} from '@tabler/icons-react'
import { apiRequest, useAPI } from '@/lib/hooks/useSWR'
import { useAuthStore } from '@/lib/store/auth'
import { useClientReady } from '@/lib/hooks/useClientReady'
import { QrCodeBox } from '@/app/components/QrCodeBox'
import { SupportContactCard } from '@/app/components/SupportContactCard'
import toast from 'react-hot-toast'

interface SponsorItem {
  id: number
  displayName: string
  amount: number
  message: string | null
  channel: string
  createdAt: string
}

interface BillingChannels {
  xorpayWechat: boolean
  xorpayAlipay: boolean
  manualQr: {
    enabled: boolean
    wechatQrUrl?: string
    alipayQrUrl?: string
    instructions?: string
  }
}

interface SponsorOrder {
  orderNo: string
  purpose?: string
  channel: string
  amountFen: number
  status: string
  qrCodeUrl?: string | null
  wechatQrUrl?: string | null
  alipayQrUrl?: string | null
  instructions?: string | null
  memo?: string | null
  payerNote?: string | null
  xorpayAoid?: string | null
  xorpayStatus?: string | null
  sponsorMessage?: string | null
  paidAt?: string | null
  createdAt: string
}

const channelLabel: Record<string, { label: string; color: 'success' | 'primary' | 'default' }> = {
  wechat: { label: '微信', color: 'success' },
  alipay: { label: '支付宝', color: 'primary' },
  other: { label: '其他', color: 'default' },
}

const PRESET_AMOUNTS = [6, 12, 25, 50, 100]

const projects = [
  {
    name: 'keytao-next',
    desc: '键道官方网站 · 词库管理 · 用户提词平台',
    href: 'https://github.com/xkinput/keytao-next',
  },
  {
    name: 'keytao-app',
    desc: 'KeyTao键道App · 跨平台桌面客户端输入法/安装工具',
    href: 'https://github.com/xkinput/keytao-app',
  },
  {
    name: 'keytao-bot',
    desc: '键道 QQ 机器人 · 自动化查词 / 播报',
    href: 'https://github.com/xkinput/keytao-bot',
  },
]

function formatPrice(fen: number) {
  return (fen / 100).toFixed(fen % 100 === 0 ? 0 : 2)
}

export default function SponsorPage() {
  const isClientReady = useClientReady()
  const user = useAuthStore(state => state.user)
  const token = useAuthStore(state => state.token)
  const loggedIn = isClientReady && Boolean(user && token)

  const { data: sponsors, isLoading, mutate: mutateSponsors } = useAPI<SponsorItem[]>('/api/sponsors')
  const { data: channelsData } = useAPI<{ channels: BillingChannels }>('/api/billing/channels')
  const { data: ordersData, mutate: mutateOrders } = useAPI<{ orders: SponsorOrder[] }>(
    loggedIn ? '/api/billing/orders' : null,
  )

  const [amountInput, setAmountInput] = useState('12')
  const [message, setMessage] = useState('')
  const [payerNote, setPayerNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(false)
  const [activeOrder, setActiveOrder] = useState<SponsorOrder | null>(null)
  const [copiedOrder, setCopiedOrder] = useState(false)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const channels = channelsData?.channels
  const xorpayEnabled = Boolean(channels?.xorpayWechat || channels?.xorpayAlipay)
  const orderCheckoutEnabled = xorpayEnabled || Boolean(channels?.manualQr?.enabled)
  const mySponsorOrders = (ordersData?.orders ?? []).filter(o => o.purpose === 'SPONSOR').slice(0, 5)

  const refreshOrder = useCallback(async (orderNo: string, silent = false) => {
    if (!silent) setChecking(true)
    try {
      const updated = await apiRequest<SponsorOrder>(`/api/billing/orders/${encodeURIComponent(orderNo)}`)
      setActiveOrder(current => (current?.orderNo === orderNo ? updated : current))
      if (updated.status === 'PAID') {
        toast.success('感谢赞助！付款已确认，您的名字已自动加入赞助名单 ☕')
        await Promise.all([mutateSponsors(), mutateOrders()])
      } else if (updated.status === 'CANCELED') {
        await mutateOrders()
      } else if (!silent) {
        toast('暂未收到付款确认，如刚付款请几秒后再试')
      }
    } catch (error) {
      if (!silent) toast.error(error instanceof Error ? error.message : '查询赞助状态失败')
    } finally {
      if (!silent) setChecking(false)
    }
  }, [mutateSponsors, mutateOrders])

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

  async function handleSponsorCheckout(channel: 'XORPAY_WECHAT' | 'XORPAY_ALIPAY' | 'MANUAL_QR') {
    const amountYuan = Number(amountInput)
    if (!Number.isFinite(amountYuan) || amountYuan < 1 || amountYuan > 10000) {
      toast.error('请输入 1 到 10000 元之间的赞助金额')
      return
    }
    setBusy(true)
    try {
      const order = await apiRequest<SponsorOrder>('/api/billing/sponsor-checkout', {
        method: 'POST',
        body: { amountYuan, channel, message: message.trim() },
      })
      setActiveOrder(order)
      setPayerNote('')
      await mutateOrders()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '创建赞助订单失败')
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
      toast.success('付款备注已提交，管理员确认后将自动为您上榜 ☕')
      await mutateOrders()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '提交备注失败')
    } finally {
      setBusy(false)
    }
  }

  async function copyOrderNo(orderNo: string) {
    try {
      await navigator.clipboard.writeText(orderNo)
      setCopiedOrder(true)
      setTimeout(() => setCopiedOrder(false), 1800)
    } catch {
      // Ignore clipboard errors
    }
  }

  return (
    <main className="min-h-dvh py-8 md:py-10">
      <div className="app-container max-w-5xl space-y-6">
        {/* Header */}
        <header className="flex flex-col gap-4 border-b border-default-200/70 pb-5 sm:flex-row sm:items-end sm:justify-between">
          <div className="max-w-2xl space-y-2">
            <p className="page-kicker">社区支持 · 开源免费</p>
            <h1 className="page-title">赞助键道项目开发</h1>
            <p className="text-sm leading-relaxed text-default-600">
              键道是一款由社区驱动的开源免费汉字输入方案。您的赞助将用于域名、服务器、AI 接口等基础设施与跨平台客户端的持续维护。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button as={NextLink} href="/ai" size="sm" color="primary" variant="flat">
              KeyTao AI 订阅
            </Button>
            <Button as="a" href="keytao://ime/billing-return" size="sm" variant="bordered">
              返回 KeyTao App
            </Button>
          </div>
        </header>

        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.9fr)]">
          {/* Left Column: Sponsor Checkout + Contact */}
          <div className="min-w-0 space-y-6">
            {/* Sponsor Payment Section — guest donations allowed directly; logged-in users can also create tracked orders */}
            <section className="surface-panel flex w-full flex-col gap-4 rounded-2xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-foreground">扫码赞助键道</h2>
              <p className="text-xs text-default-500 mt-0.5">
                未登录也可直接扫码捐赠；登录账号赞助可自动绑定您的 ID 与登录名并留存订单记录。
              </p>
            </div>
            {loggedIn && user ? (
              <Chip size="sm" variant="flat" color="primary" startContent={<IconUser className="h-3.5 w-3.5" />}>
                {user.nickname && user.nickname !== user.name ? `${user.nickname} (@${user.name})` : user.name} · #{user.id}
              </Chip>
            ) : isClientReady ? (
              <Button as={NextLink} href="/login?redirect=/sponsor" size="sm" variant="flat" color="primary">
                登录绑定账号（可选）
              </Button>
            ) : null}
          </div>

          {!isClientReady ? (
            <div className="flex justify-center py-6"><Spinner size="sm" /></div>
          ) : !loggedIn ? (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row gap-5 justify-center">
                <div className="flex-1 flex flex-col items-center gap-2.5 rounded-xl border border-default-200 bg-background/60 p-4">
                  <Chip color="success" variant="flat" size="sm">微信赞赏 / 收款码</Chip>
                  <div className="relative w-48 h-48 rounded-xl overflow-hidden border border-default-100 bg-white p-1.5 shadow-sm">
                    <Image src="/wechat.jpg" alt="微信赞赏码" fill className="object-contain" />
                  </div>
                </div>
                <div className="flex-1 flex flex-col items-center gap-2.5 rounded-xl border border-default-200 bg-background/60 p-4">
                  <Chip color="primary" variant="flat" size="sm">支付宝收款码</Chip>
                  <div className="relative w-48 h-48 rounded-xl overflow-hidden border border-default-100 bg-white p-1.5 shadow-sm">
                    <Image src="/alipay.jpg" alt="支付宝收款码" fill className="object-contain" />
                  </div>
                </div>
              </div>

              <div className="rounded-xl border-2 border-warning/60 bg-warning/10 p-4 text-center space-y-1.5">
                <p className="text-base font-bold text-foreground sm:text-lg">
                  扫码转账备注请务必填写：您的个人账号（或昵称）+ 赞助留言
                </p>
                <p className="text-xs sm:text-sm text-default-600">
                  示例：<span className="font-semibold text-foreground">键道赞助 + 账号名 + 留言内容</span>（您的名字与留言将展示在下方赞助者名单，并便于关联赞助者徽章）。
                </p>
                <p className="text-xs text-default-500">
                  付款后如需加急登记或关联账号，请添加下方客服（默认微信 <span className="font-mono font-semibold text-foreground">reasink</span>，可切 QQ）发送<span className="font-semibold text-foreground">付款截图 + 个人账号</span>。
                </p>
              </div>
            </div>
          ) : orderCheckoutEnabled ? (
            activeOrder ? (
              <div className="rounded-xl border border-default-200 bg-background/70 p-5 flex flex-col items-center gap-4">
                <div className="w-full flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold">订单 <code className="font-mono">{activeOrder.orderNo}</code></span>
                    <Chip size="sm" variant="flat" color={activeOrder.status === 'PAID' ? 'success' : 'warning'}>
                      {activeOrder.status === 'PAID' ? '已收款' : '等待付款'}
                    </Chip>
                  </div>
                  <span className="font-mono text-lg font-bold text-pink-500">¥{formatPrice(activeOrder.amountFen)}</span>
                </div>

                {activeOrder.status === 'PENDING' && activeOrder.channel === 'MANUAL_QR' ? (
                  <div className="w-full space-y-4">
                    <div className="flex flex-col sm:flex-row gap-4 justify-center">
                      <div className="flex-1 flex flex-col items-center gap-2">
                        <Chip color="success" variant="flat" size="sm">微信收款码</Chip>
                        <div className="relative w-48 h-48 rounded-xl overflow-hidden border border-default-100 bg-white p-1.5 shadow-sm">
                          <Image src={activeOrder.wechatQrUrl || '/wechat.jpg'} alt="微信赞赏码" fill className="object-contain" />
                        </div>
                      </div>
                      <div className="flex-1 flex flex-col items-center gap-2">
                        <Chip color="primary" variant="flat" size="sm">支付宝收款码</Chip>
                        <div className="relative w-48 h-48 rounded-xl overflow-hidden border border-default-100 bg-white p-1.5 shadow-sm">
                          <Image src={activeOrder.alipayQrUrl || '/alipay.jpg'} alt="支付宝收款码" fill className="object-contain" />
                        </div>
                      </div>
                    </div>

                    <div className="rounded-xl border-2 border-warning/60 bg-warning/10 p-4 text-center space-y-2">
                      <p className="text-base font-bold text-foreground sm:text-lg">
                        转账备注请务必填写：您的个人账号 + 键道赞助
                      </p>
                      <p className="text-sm font-semibold text-primary">
                        推荐备注：<code className="rounded bg-background/80 px-2 py-0.5 font-mono">{user?.name} (#{user?.id}) + 键道赞助 + {activeOrder.memo || activeOrder.orderNo}</code>
                      </p>
                      <Button
                        size="sm"
                        color="primary"
                        onPress={() => copyOrderNo(`${user?.name ?? ''} (#${user?.id ?? ''}) + 键道赞助 + ${activeOrder.memo || activeOrder.orderNo}`)}
                      >
                        {copiedOrder ? '已复制备注' : '一键复制转账备注'}
                      </Button>
                      <p className="text-xs text-default-600">
                        付款后请提交下方备注，或把<span className="font-semibold text-foreground">付款截图 + 个人账号</span>发送给下方客服（默认微信 <span className="font-mono font-semibold">reasink</span>）以便核对登记。
                      </p>
                    </div>

                    <form onSubmit={handleSubmitNote} className="mx-auto flex max-w-md flex-col gap-2">
                      <Input
                        label="付款备注（转账昵称 / 单号后四位）"
                        placeholder="提交后管理员在后台一键确认并登记赞助"
                        value={payerNote}
                        onValueChange={setPayerNote}
                        maxLength={200}
                      />
                      <Button type="submit" color="primary" size="sm" isLoading={busy}>我已付款，提交核对备注</Button>
                    </form>
                  </div>
                ) : activeOrder.status === 'PENDING' && activeOrder.qrCodeUrl ? (
                  <>
                    <QrCodeBox
                      value={activeOrder.qrCodeUrl}
                      size={200}
                      alt={activeOrder.channel === 'XORPAY_ALIPAY' ? '支付宝赞助二维码' : '微信赞助二维码'}
                    />
                    <p className="text-xs text-default-500 text-center">
                      请使用 <span className="font-semibold text-foreground">{activeOrder.channel === 'XORPAY_ALIPAY' ? '支付宝' : '微信'}</span> 扫码支付，系统自动监听回调，无需手动备注。
                    </p>
                    {activeOrder.xorpayAoid && (
                      <p className="font-mono text-[11px] text-default-400">XorPay 交易号：{activeOrder.xorpayAoid}</p>
                    )}
                  </>
                ) : null}

                {activeOrder.status === 'PAID' && (
                  <div className="w-full rounded-lg border border-success/30 bg-success/10 p-3 text-center text-sm text-success">
                    赞助已到账！感谢支持，您的记录已自动添加到下方赞助者名单 ☕
                  </div>
                )}

                <div className="flex flex-wrap justify-center gap-2">
                  {activeOrder.status === 'PENDING' && (
                    <Button size="sm" color="primary" isLoading={checking} startContent={<IconRefresh className="h-4 w-4" />} onPress={() => refreshOrder(activeOrder.orderNo)}>
                      刷新状态
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="bordered"
                    startContent={copiedOrder ? <IconCheck className="h-4 w-4" /> : <IconCopy className="h-4 w-4" />}
                    onPress={() => copyOrderNo(activeOrder.orderNo)}
                  >
                    {copiedOrder ? '已复制订单号' : '复制订单号'}
                  </Button>
                  <Button size="sm" variant="light" onPress={() => setActiveOrder(null)}>
                    重新选择金额
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="space-y-2">
                  <div className="text-xs font-medium text-default-500">选择赞助金额（元）</div>
                  <div className="flex flex-wrap gap-2">
                    {PRESET_AMOUNTS.map(val => (
                      <Button
                        key={val}
                        size="sm"
                        variant={Number(amountInput) === val ? 'solid' : 'bordered'}
                        color={Number(amountInput) === val ? 'primary' : 'default'}
                        onPress={() => setAmountInput(String(val))}
                      >
                        ¥{val}
                      </Button>
                    ))}
                  </div>
                  <Input
                    type="number"
                    label="自定义金额（元）"
                    placeholder="1 - 10000"
                    value={amountInput}
                    onValueChange={setAmountInput}
                    min={1}
                    max={10000}
                  />
                </div>

                <Input
                  label="赞助留言（选填）"
                  placeholder="想对键道说的话，支付确认后将展示在赞助名单中"
                  value={message}
                  onValueChange={setMessage}
                  maxLength={300}
                />

                <div className="flex flex-wrap gap-3">
                  {channels?.xorpayWechat && (
                    <Button
                      color="success"
                      isLoading={busy}
                      startContent={<IconBrandWechat className="h-4 w-4" />}
                      onPress={() => handleSponsorCheckout('XORPAY_WECHAT')}
                    >
                      微信扫码赞助 ¥{amountInput || '—'}
                    </Button>
                  )}
                  {channels?.xorpayAlipay && (
                    <Button
                      color="primary"
                      isLoading={busy}
                      startContent={<IconBrandAlipay className="h-4 w-4" />}
                      onPress={() => handleSponsorCheckout('XORPAY_ALIPAY')}
                    >
                      支付宝扫码赞助 ¥{amountInput || '—'}
                    </Button>
                  )}
                  {channels?.manualQr?.enabled && (
                    <Button
                      color={!xorpayEnabled ? 'primary' : 'default'}
                      variant={!xorpayEnabled ? 'solid' : 'bordered'}
                      isLoading={busy}
                      onPress={() => handleSponsorCheckout('MANUAL_QR')}
                    >
                      微信 / 支付宝扫码赞助 ¥{amountInput || '—'}
                    </Button>
                  )}
                </div>
              </div>
            )
          ) : (
            /* Fallback static QR codes when XorPay env vars are not yet configured */
            <div className="flex flex-col sm:flex-row gap-6 justify-center">
              <div className="flex-1 flex flex-col items-center gap-3 rounded-xl border border-default-200 bg-background/60 p-4">
                <Chip color="success" variant="flat" size="sm">微信支付</Chip>
                <div className="relative w-44 h-44 rounded-xl overflow-hidden border border-default-100 bg-white">
                  <Image src="/wechat.jpg" alt="微信赞赏码" fill className="object-contain" />
                </div>
                <p className="text-xs text-default-400 text-center">
                  扫码备注您的用户名 <span className="font-semibold text-foreground">{user?.name}</span> (#{user?.id}) 及留言
                </p>
              </div>
              <div className="flex-1 flex flex-col items-center gap-3 rounded-xl border border-default-200 bg-background/60 p-4">
                <Chip color="primary" variant="flat" size="sm">支付宝</Chip>
                <div className="relative w-44 h-44 rounded-xl overflow-hidden border border-default-100 bg-white">
                  <Image src="/alipay.jpg" alt="支付宝收款码" fill className="object-contain" />
                </div>
                <p className="text-xs text-default-400 text-center">
                  扫码备注您的用户名 <span className="font-semibold text-foreground">{user?.name}</span> (#{user?.id}) 及留言
                </p>
              </div>
            </div>
          )}

          {loggedIn && mySponsorOrders.length > 0 && (
            <>
              <Divider />
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-default-500">
                  <span className="font-semibold">我最近的赞助订单</span>
                  <NextLink href="/ai#orders" className="text-primary hover:underline">查看全部订单 →</NextLink>
                </div>
                <div className="divide-y divide-default-100 rounded-xl border border-default-200/70">
                  {mySponsorOrders.map(order => (
                    <div key={order.orderNo} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-default-600">{order.orderNo}</span>
                        <span className="font-semibold text-pink-500">¥{formatPrice(order.amountFen)}</span>
                        <Chip size="sm" variant="flat" color={order.status === 'PAID' ? 'success' : 'warning'} className="h-4 text-[10px]">
                          {order.status === 'PAID' ? '已收款' : order.status === 'PENDING' ? '待付款' : '已取消'}
                        </Chip>
                      </div>
                      <span className="text-default-400">
                        {new Date(order.createdAt).toLocaleDateString('zh-CN')}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </section>

            {/* Support Contact Card */}
            <SupportContactCard orderNo={activeOrder?.orderNo} accountHint={user?.name} />
          </div>

          {/* Right Column: Covered Costs, Sponsors Wall & Open Source Projects */}
          <aside className="min-w-0 space-y-6">
            {/* Covered costs */}
            <section className="surface-panel flex w-full flex-col gap-3 rounded-2xl p-5">
              <h2 className="text-sm font-bold text-foreground">赞助将用于</h2>
              <ul className="space-y-2 text-xs leading-relaxed text-default-600">
                <li className="flex items-start gap-2"><IconHeart aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pink-400" />喵喵 AI · QQ 机器人运营与基础设施</li>
                <li className="flex items-start gap-2"><IconHeart aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pink-400" />键道加词词库管理系统（本网站）</li>
                <li className="flex items-start gap-2"><IconHeart aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pink-400" />KeyTao 跨平台输入法客户端更新维护</li>
                <li className="flex items-start gap-2"><IconHeart aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pink-400" />以及 xkinput 开源组织下的全部生态项目</li>
              </ul>
            </section>

            {/* Sponsors list */}
            <section className="surface-panel flex w-full flex-col gap-3 rounded-2xl p-5">
              <h2 className="flex items-center gap-2 text-sm font-bold text-foreground">
                <IconHeart aria-hidden="true" className="h-4 w-4 text-pink-400" />
                赞助者名单
              </h2>
              {isLoading ? (
                <div className="flex justify-center py-6"><Spinner size="sm" /></div>
              ) : !sponsors || sponsors.length === 0 ? (
                <p className="py-5 text-center text-xs text-default-400">暂无赞助者，成为第一位支持者 ☕</p>
              ) : (
                <div className="max-h-[380px] divide-y divide-default-100 overflow-y-auto overscroll-contain rounded-xl border border-default-200/80 bg-background/60">
                  {sponsors.map(s => {
                    const ch = channelLabel[s.channel] ?? channelLabel.other
                    return (
                      <div key={s.id} className="flex items-start gap-2.5 px-3.5 py-2.5">
                        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-pink-100 dark:bg-pink-900/30">
                          <IconCoffee aria-hidden="true" className="h-3.5 w-3.5 text-pink-400" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-semibold text-foreground">{s.displayName}</span>
                            <Chip size="sm" color={ch.color} variant="flat" className="h-4 text-[10px]">{ch.label}</Chip>
                            <span className="font-mono text-xs font-semibold text-pink-500">¥{s.amount}</span>
                          </div>
                          {s.message && (
                            <p className="mt-0.5 truncate text-[11px] text-default-500">{s.message}</p>
                          )}
                        </div>
                        <span className="mt-0.5 shrink-0 text-[10px] text-default-400">
                          {new Date(s.createdAt).toLocaleDateString('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' })}
                        </span>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>

            {/* Open source projects */}
            <section className="surface-panel flex w-full flex-col gap-2.5 rounded-2xl p-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-foreground">开源项目</h2>
                <Link
                  href="https://github.com/xkinput"
                  isExternal
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                >
                  xkinput 组织
                  <IconExternalLink aria-hidden="true" className="h-3 w-3" />
                </Link>
              </div>
              {projects.map(p => (
                <Link
                  key={p.name}
                  href={p.href}
                  isExternal
                  className="group flex items-center justify-between rounded-xl border border-default-200/80 bg-background/70 px-3.5 py-2.5 transition-colors hover:border-primary/40 hover:bg-content2/60"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <IconBrandGithubFilled title="GitHub" className="h-4 w-4 shrink-0 text-default-500" />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-foreground">xkinput / {p.name}</p>
                      <p className="truncate text-[11px] text-default-400">{p.desc}</p>
                    </div>
                  </div>
                  <IconExternalLink aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-default-300 transition-colors group-hover:text-primary" />
                </Link>
              ))}
            </section>
          </aside>
        </div>
      </div>
    </main>
  )
}
