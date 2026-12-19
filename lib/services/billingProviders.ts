import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { PaymentChannel, PaymentOrder, Prisma, SubscriptionPlan, SubscriptionSource } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { consumeRateLimit } from '@/lib/sharedRateLimit'
import { billingChannels } from './billingChannels'
import { activateSubscriptionForUser, ensureDefaultSubscriptionPlans, lockAiAccount } from './aiEntitlement'

export class BillingError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export async function providerJson(url: string, init?: RequestInit) {
  const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(8000) })
  if (!response.ok) throw new BillingError('支付服务暂不可用', 502)
  return record(await response.json())
}

const md5 = (value: string) => createHash('md5').update(value, 'utf8').digest('hex')
const env = process.env

export function signLantu(fields: Record<string, string>, key: string) {
  const joined = Object.keys(fields).sort().filter(name => name !== 'sign' && fields[name])
    .map(name => `${name}=${fields[name]}`).join('&')
  return md5(`${joined}&key=${key}`).toUpperCase()
}

export function verifyLantu(fields: Record<string, string>, key: string) {
  const signed = Object.fromEntries(['code', 'timestamp', 'mch_id', 'order_no', 'out_trade_no', 'pay_no', 'total_fee']
    .map(name => [name, fields[name]]))
  return !!key && /^[a-f\d]{32}$/i.test(fields.sign ?? '')
    && Object.values(signed).every(Boolean)
    && timingSafeEqual(Buffer.from(fields.sign.toUpperCase()), Buffer.from(signLantu(signed, key)))
}

// ── XorPay (https://xorpay.com/htdocs/xorpay.md) ──────────────────────────────
// Sign formula: MD5(concat of raw parameter values in fixed order + app_secret) -> 32-char lowercase hex.
export function signXorpay(...parts: string[]) {
  return md5(parts.join('')).toLowerCase()
}

export function verifyXorpayCallback(fields: Record<string, string>, appSecret: string) {
  const aoid = fields.aoid ?? ''
  const orderId = fields.order_id ?? ''
  const payPrice = fields.pay_price ?? ''
  const payTime = fields.pay_time ?? ''
  const sign = fields.sign ?? ''
  if (!appSecret || !aoid || !orderId || !payPrice || !payTime || !/^[a-f\d]{32}$/i.test(sign)) {
    return false
  }
  const expected = signXorpay(aoid, orderId, payPrice, payTime, appSecret)
  return timingSafeEqual(Buffer.from(sign.toLowerCase()), Buffer.from(expected))
}

function xorpayCredentials() {
  const aid = env.XORPAY_AID?.trim()
  const appSecret = env.XORPAY_APP_SECRET?.trim()
  if (!aid || !appSecret) throw new BillingError('XorPay 支付渠道未配置', 503)
  const notifyUrl = env.XORPAY_NOTIFY_URL?.trim() || 'https://keytao.rea.ink/api/billing/webhook/xorpay'
  return { aid, appSecret, notifyUrl }
}

function xorpayErrorMessage(status: string): string {
  switch (status) {
    case 'fee_error': return 'XorPay 账户手续费余额不足，请联系管理员充值'
    case 'sign_error': return '支付签名校验失败，请检查 XorPay 密钥配置'
    case 'pay_type_error': return '不支持的支付方式'
    case 'order_expire': return '订单已过期，请重新下单'
    case 'app_off': return '支付商户暂不可用，请联系客服'
    case 'aid_not_exist': return 'XorPay 商户号配置无效'
    case 'wechat_api_error': return '微信支付通道暂时异常，请稍后重试或联系客服'
    case 'alipay_api_error': return '支付宝通道暂时异常，请稍后重试或联系客服'
    default: return status ? `支付下单失败（${status}）` : '支付服务暂不可用'
  }
}

function xorpayPayType(channel: PaymentChannel): 'native' | 'alipay' | null {
  return channel === 'XORPAY_WECHAT' ? 'native' : channel === 'XORPAY_ALIPAY' ? 'alipay' : null
}

async function xorpayCreateOrder(params: {
  name: string
  payType: 'native' | 'alipay'
  amountFen: number
  orderNo: string
  userId: number
  more: string
}) {
  const { aid, appSecret, notifyUrl } = xorpayCredentials()
  const price = (params.amountFen / 100).toFixed(2)
  const sign = signXorpay(params.name, params.payType, price, params.orderNo, notifyUrl, appSecret)
  const body = new URLSearchParams({
    name: params.name,
    pay_type: params.payType,
    price,
    order_id: params.orderNo,
    notify_url: notifyUrl,
    order_uid: String(params.userId),
    more: params.more,
    expire: '7200',
    sign,
  })
  const result = await providerJson(`https://xorpay.com/api/pay/${encodeURIComponent(aid)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })
  const status = text(result.status)
  if (status !== 'ok') {
    throw new BillingError(xorpayErrorMessage(status), status === 'fee_error' || status === 'app_off' ? 503 : 502)
  }
  const aoid = text(result.aoid)
  const info = record(result.info)
  const qr = text(info.qr)
  if (!aoid || !qr) throw new BillingError('XorPay 未返回支付二维码', 502)
  return { aoid, qrCodeUrl: qr }
}

export async function queryXorpayStatus(aoid?: string | null, orderNo?: string) {
  const { aid, appSecret } = xorpayCredentials()
  if (aoid) {
    const result = await providerJson(`https://xorpay.com/api/query/${encodeURIComponent(aoid)}`)
    return { status: text(result.status), raw: result }
  }
  if (!orderNo) throw new BillingError('缺少订单号')
  const sign = signXorpay(orderNo, appSecret)
  const query = new URLSearchParams({ order_id: orderNo, sign }).toString()
  const result = await providerJson(`https://xorpay.com/api/query2/${encodeURIComponent(aid)}?${query}`)
  return { status: text(result.status), raw: result }
}

function amountFen(value: unknown) {
  const amount = typeof value === 'number' ? String(value) : text(value)
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(amount)) return -1
  const [yuan, fraction = ''] = amount.split('.')
  return Number(yuan) * 100 + Number(fraction.padEnd(2, '0'))
}

function lantuMethod(channel: PaymentChannel) {
  return channel === 'LANTU_WECHAT' ? 'wxpay' : channel === 'LANTU_ALIPAY' ? 'alipay' : null
}

async function lantuRequest(method: string, action: string, fields: Record<string, string>) {
  if (!env.LANTU_MCH_ID || !env.LANTU_API_KEY) throw new BillingError('支付渠道未启用', 503)
  const params = { ...fields, mch_id: env.LANTU_MCH_ID, timestamp: String(Math.floor(Date.now() / 1000)) }
  const result = await providerJson(`https://api.ltzf.cn/api/${method}/${action}`, {
    method: 'POST', body: new URLSearchParams({ ...params, sign: signLantu(params, env.LANTU_API_KEY) }),
  })
  if (result.code !== 0) throw new BillingError('支付服务未接受订单请求', 502)
  return result.data
}

function afdianPlan(slug: string) {
  try { return text(record(JSON.parse(env.AFDIAN_PLAN_MAPPING ?? '{}'))[slug]) } catch { return '' }
}

type CheckoutData = {
  checkoutUrl?: string | null
  qrCodeUrl?: string | null
  xorpayAoid?: string | null
  xorpayStatus?: string | null
}
type CheckoutContext = {
  order: PaymentOrder
  plan: SubscriptionPlan | null
  itemName: string
  more: string
}
type Provider = {
  enabled: () => boolean
  checkout: (ctx: CheckoutContext) => Promise<CheckoutData>
}

function lantuProvider(method: 'wxpay' | 'alipay'): Provider {
  return {
    enabled: () => method === 'wxpay' ? billingChannels().lantuWechat : billingChannels().lantuAlipay,
    async checkout({ order, itemName }) {
      const result = await lantuRequest(method, 'native', {
        out_trade_no: order.orderNo, total_fee: (order.amountFen / 100).toFixed(2),
        body: itemName, notify_url: env.LANTU_NOTIFY_URL!,
      })
      const qrCodeUrl = method === 'alipay' ? text(result) : text(record(result).QRcode_url)
      if (!qrCodeUrl) throw new BillingError('支付服务未返回二维码', 502)
      return { checkoutUrl: text(record(result).code_url) || null, qrCodeUrl }
    },
  }
}

function xorpayProvider(payType: 'native' | 'alipay'): Provider {
  return {
    enabled: () => payType === 'native' ? billingChannels().xorpayWechat : billingChannels().xorpayAlipay,
    async checkout({ order, itemName, more }) {
      const { aoid, qrCodeUrl } = await xorpayCreateOrder({
        name: itemName,
        payType,
        amountFen: order.amountFen,
        orderNo: order.orderNo,
        userId: order.userId,
        more,
      })
      return { xorpayAoid: aoid, xorpayStatus: 'new', qrCodeUrl }
    },
  }
}

const checkoutProviders = {
  XORPAY_WECHAT: xorpayProvider('native'),
  XORPAY_ALIPAY: xorpayProvider('alipay'),
  LANTU_WECHAT: lantuProvider('wxpay'),
  LANTU_ALIPAY: lantuProvider('alipay'),
  AFDIAN: {
    enabled: () => billingChannels().afdian,
    async checkout({ order, plan }) {
      if (!plan) throw new BillingError('此渠道不支持赞助下单')
      const planId = afdianPlan(plan.slug)
      if (!planId) throw new BillingError('此套餐未配置爱发电支付')
      const url = new URL('https://afdian.com/order/create')
      url.search = new URLSearchParams({
        user_id: env.AFDIAN_USER_ID!, plan_id: planId,
        custom_order_id: order.orderNo, remark: order.orderNo,
      }).toString()
      return { checkoutUrl: url.href }
    },
  },
  MANUAL_QR: {
    enabled: () => billingChannels().manualQr.enabled,
    async checkout() { return {} },
  },
} satisfies Record<string, Provider>

export function publicOrder(order: PaymentOrder & { plan?: { slug: string; name: string } | null }) {
  const {
    orderNo, purpose, channel, amountFen, status, checkoutUrl, qrCodeUrl,
    payerNote, sponsorMessage, xorpayAoid, xorpayStatus, paidAt, createdAt, plan,
  } = order
  return {
    orderNo, purpose, channel, amountFen, status, checkoutUrl, qrCodeUrl,
    payerNote, sponsorMessage, xorpayAoid, xorpayStatus, paidAt, createdAt,
    ...(plan !== undefined && { plan }),
    ...(channel === 'MANUAL_QR' && { memo: orderNo, ...billingChannels().manualQr }),
  }
}

const PENDING_ORDER_TTL_MS = 24 * 60 * 60 * 1000
const MANUAL_ORDER_TTL_MS = 72 * 60 * 60 * 1000
const MAX_PENDING_ORDERS_PER_USER = 10

async function enforcePendingOrderLimit(userId: number) {
  const now = Date.now()
  await prisma.paymentOrder.updateMany({
    where: {
      userId,
      status: 'PENDING',
      OR: [
        { channel: 'MANUAL_QR', createdAt: { lt: new Date(now - MANUAL_ORDER_TTL_MS) } },
        { channel: { not: 'MANUAL_QR' }, createdAt: { lt: new Date(now - PENDING_ORDER_TTL_MS) } },
      ],
    },
    data: { status: 'CANCELED' },
  })
  const pendingCount = await prisma.paymentOrder.count({ where: { userId, status: 'PENDING' } })
  if (pendingCount >= MAX_PENDING_ORDERS_PER_USER) {
    throw new BillingError('待支付订单过多，请先完成已有订单或稍后再试', 429)
  }
}

async function userMoreTag(userId: number, purpose: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, nickname: true } })
  const label = (user?.name || user?.nickname || `u${userId}`).slice(0, 32)
  return `${purpose}:#${userId}:${label}`
}

export async function checkout(userId: number, slug: string, channel: string) {
  if (!Object.hasOwn(checkoutProviders, channel)) throw new BillingError('无效的支付渠道')
  const key = channel as keyof typeof checkoutProviders
  const provider = checkoutProviders[key]
  if (!provider.enabled()) throw new BillingError('支付渠道未启用', 503)
  await ensureDefaultSubscriptionPlans()
  const plan = await prisma.subscriptionPlan.findFirst({
    where: { slug, enabled: true, tier: { in: ['lite', 'pro', 'max'] }, priceFen: { gt: 0 } },
  })
  if (!plan) throw new BillingError('无效的套餐', 404)
  await enforcePendingOrderLimit(userId)
  const more = await userMoreTag(userId, 'SUB')
  const order = await prisma.paymentOrder.create({
    data: {
      orderNo: 'KT' + randomBytes(key === 'MANUAL_QR' ? 6 : 14).toString('hex').toUpperCase(),
      userId,
      purpose: 'SUBSCRIPTION',
      planId: plan.id,
      amountFen: plan.priceFen,
      channel: key,
    },
  })
  const cycleLabel = plan.billingCycle === 'yearly' ? '年付' : '月付'
  const result = await provider.checkout({
    order,
    plan,
    itemName: `KeyTao AI ${plan.name} (${cycleLabel})`,
    more,
  })
  return publicOrder(await prisma.paymentOrder.update({ where: { id: order.id }, data: result }))
}

export async function sponsorCheckout(
  userId: number,
  amountYuan: number,
  channel: string,
  message?: string,
) {
  if (!['XORPAY_WECHAT', 'XORPAY_ALIPAY', 'MANUAL_QR'].includes(channel)) {
    throw new BillingError('赞助暂不支持该支付渠道')
  }
  const key = channel as keyof typeof checkoutProviders
  const provider = checkoutProviders[key]
  if (!provider.enabled()) throw new BillingError('支付渠道未启用', 503)
  if (!Number.isFinite(amountYuan) || amountYuan < 1 || amountYuan > 10_000) {
    throw new BillingError('赞助金额需在 1 到 10000 元之间')
  }
  const fen = Math.round(amountYuan * 100)
  if (Math.abs(fen - amountYuan * 100) > 1e-6 || fen < 100) {
    throw new BillingError('赞助金额最多保留两位小数')
  }
  const cleanMessage = (message ?? '').trim().slice(0, 300) || null
  await enforcePendingOrderLimit(userId)
  const more = await userMoreTag(userId, 'SPONSOR')
  const order = await prisma.paymentOrder.create({
    data: {
      orderNo: 'KS' + randomBytes(key === 'MANUAL_QR' ? 6 : 14).toString('hex').toUpperCase(),
      userId,
      purpose: 'SPONSOR',
      planId: null,
      amountFen: fen,
      channel: key,
      sponsorMessage: cleanMessage,
    },
  })
  const result = await provider.checkout({
    order,
    plan: null,
    itemName: `键道项目赞助 ¥${(fen / 100).toFixed(fen % 100 === 0 ? 0 : 2)}`,
    more,
  })
  return publicOrder(await prisma.paymentOrder.update({ where: { id: order.id }, data: result }))
}

export async function fulfillOrder(
  orderNo: string,
  channel: PaymentChannel,
  source: SubscriptionSource,
  trade: string,
  amount: number,
  expectedPlanId?: number,
  extra?: { xorpayAoid?: string; xorpayStatus?: string; rawMetadata?: Prisma.InputJsonValue },
) {
  if (!trade) throw new BillingError('缺少支付流水号')
  return prisma.$transaction(async tx => {
    const order = await tx.paymentOrder.findUnique({
      where: { orderNo },
      include: { plan: true, user: { select: { id: true, name: true, nickname: true } } },
    })
    if (
      !order
      || order.channel !== channel
      || order.amountFen !== amount
      || (expectedPlanId !== undefined && order.planId !== expectedPlanId)
    ) {
      throw new BillingError('支付与订单不匹配', 409)
    }
    const providerTradeNo = `${source}:${trade}`
    await lockAiAccount(tx, order.userId)
    const changed = await tx.paymentOrder.updateMany({
      where: { id: order.id, status: 'PENDING' },
      data: {
        status: 'PAID',
        providerTradeNo,
        paidAt: new Date(),
        ...(extra?.xorpayAoid && { xorpayAoid: extra.xorpayAoid }),
        ...(extra?.xorpayStatus && { xorpayStatus: extra.xorpayStatus }),
        ...(extra?.rawMetadata !== undefined && { rawMetadata: extra.rawMetadata }),
      },
    })
    if (changed.count) {
      if (order.purpose === 'SPONSOR') {
        const sponsorChannel = channel === 'XORPAY_ALIPAY' || channel === 'LANTU_ALIPAY'
          ? 'alipay'
          : channel === 'XORPAY_WECHAT' || channel === 'LANTU_WECHAT'
            ? 'wechat'
            : 'other'
        await tx.sponsor.create({
          data: {
            payerName: order.user.name || order.user.nickname || `用户#${order.userId}`,
            remark: order.user.nickname || order.user.name || null,
            amount: Math.max(1, Math.round(order.amountFen / 100)),
            message: order.sponsorMessage,
            channel: sponsorChannel,
            visible: true,
            userId: order.userId,
          },
        })
      } else if (order.planId) {
        await activateSubscriptionForUser({ userId: order.userId, planId: order.planId, source }, tx)
      }
    } else if (!await tx.paymentOrder.count({ where: { id: order.id, providerTradeNo, status: 'PAID' } })) {
      throw new BillingError('订单状态冲突', 409)
    } else if (extra?.xorpayStatus) {
      await tx.paymentOrder.update({
        where: { id: order.id },
        data: {
          xorpayStatus: extra.xorpayStatus,
          ...(extra.rawMetadata !== undefined && { rawMetadata: extra.rawMetadata }),
        },
      })
    }
  })
}

export async function xorpayWebhook(fields: Record<string, string>) {
  const { appSecret } = xorpayCredentials()
  if (!verifyXorpayCallback(fields, appSecret)) {
    throw new BillingError('XorPay 回调签名无效', 403)
  }
  const orderNo = text(fields.order_id)
  const aoid = text(fields.aoid)
  const paidFen = amountFen(fields.pay_price)
  if (!orderNo || !aoid || paidFen < 1) {
    throw new BillingError('XorPay 回调参数无效', 400)
  }
  const order = await prisma.paymentOrder.findUnique({ where: { orderNo } })
  if (!order || !xorpayPayType(order.channel)) {
    throw new BillingError('订单不存在', 404)
  }
  if (order.xorpayAoid && order.xorpayAoid !== aoid) {
    throw new BillingError('XorPay 订单号不匹配', 409)
  }
  if (order.amountFen !== paidFen) {
    throw new BillingError('支付金额与订单不匹配', 409)
  }
  // Secondary verification against XorPay query API as recommended by xorpay.md.
  const query = await queryXorpayStatus(aoid, orderNo)
  if (query.status !== 'payed' && query.status !== 'success') {
    await prisma.paymentOrder.update({
      where: { id: order.id },
      data: { xorpayStatus: query.status || 'unknown' },
    }).catch(() => undefined)
    throw new BillingError(`XorPay 订单尚未确认收款（${query.status || 'unknown'}）`, 409)
  }
  let detail: unknown = null
  if (fields.detail) {
    try { detail = JSON.parse(fields.detail) } catch { detail = fields.detail }
  }
  const rawMetadata = {
    aoid,
    payPrice: fields.pay_price,
    payTime: fields.pay_time,
    more: fields.more ?? '',
    detail,
    verifiedStatus: query.status,
  } as Prisma.InputJsonValue
  await fulfillOrder(orderNo, order.channel, 'XORPAY', aoid, paidFen, undefined, {
    xorpayAoid: aoid,
    xorpayStatus: 'success',
    rawMetadata,
  })
}

export async function syncXorpayOrder(orderNo: string) {
  const order = await prisma.paymentOrder.findUnique({
    where: { orderNo },
    include: { plan: { select: { slug: true, name: true } } },
  })
  if (!order) throw new BillingError('订单不存在', 404)
  if (!xorpayPayType(order.channel)) return publicOrder(order)
  if (order.status !== 'PENDING') return publicOrder(order)
  const query = await queryXorpayStatus(order.xorpayAoid, order.orderNo)
  const status = query.status || 'unknown'
  if (status === 'payed' || status === 'success') {
    const trade = order.xorpayAoid || order.orderNo
    await fulfillOrder(order.orderNo, order.channel, 'XORPAY', trade, order.amountFen, undefined, {
      ...(order.xorpayAoid && { xorpayAoid: order.xorpayAoid }),
      xorpayStatus: status,
    })
  } else if (status === 'expire') {
    await prisma.paymentOrder.updateMany({
      where: { id: order.id, status: 'PENDING' },
      data: { status: 'CANCELED', xorpayStatus: 'expire' },
    })
  } else if (status !== order.xorpayStatus) {
    await prisma.paymentOrder.update({
      where: { id: order.id },
      data: { xorpayStatus: status },
    })
  }
  return publicOrder(await prisma.paymentOrder.findUniqueOrThrow({
    where: { id: order.id },
    include: { plan: { select: { slug: true, name: true } } },
  }))
}

async function fulfillLantu(data: Record<string, unknown>, method: string) {
  if (data.mch_id !== env.LANTU_MCH_ID) throw new BillingError('支付状态无效')
  return fulfillOrder(text(data.out_trade_no), method === 'wxpay' ? 'LANTU_WECHAT' : 'LANTU_ALIPAY',
    'LANTU', text(data.order_no), amountFen(data.total_fee))
}

export async function lantuWebhook(fields: Record<string, string>) {
  if (!verifyLantu(fields, env.LANTU_API_KEY ?? '') || fields.code !== '0' || !/^(WX|AL)/.test(fields.order_no)) {
    throw new BillingError('支付签名无效', 403)
  }
  await fulfillLantu(fields, fields.order_no.startsWith('WX') ? 'wxpay' : 'alipay')
}

export async function listUserOrders(userId: number) {
  const orders = await prisma.paymentOrder.findMany({
    where: { userId },
    include: { plan: { select: { slug: true, name: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 50,
  })
  return orders.map(publicOrder)
}

export async function userOrder(userId: number, orderNo: string) {
  const order = await prisma.paymentOrder.findFirst({
    where: { userId, orderNo },
    include: { plan: { select: { slug: true, name: true } } },
  })
  if (!order) throw new BillingError('订单不存在', 404)
  if (order.status !== 'PENDING') return publicOrder(order)
  if (xorpayPayType(order.channel)) {
    const orderLimit = await consumeRateLimit(`billing:xorpay:poll:order:${order.orderNo}`, { limit: 1, windowMs: 3000 })
    if (!orderLimit.allowed) return publicOrder(order)
    const globalLimit = await consumeRateLimit('billing:xorpay:poll:global', { limit: 40, windowMs: 5000 })
    if (!globalLimit.allowed) return publicOrder(order)
    return syncXorpayOrder(order.orderNo)
  }
  const method = lantuMethod(order.channel)
  if (!method) return publicOrder(order)
  const orderLimit = await consumeRateLimit(`billing:lantu:poll:order:${order.orderNo}`, { limit: 1, windowMs: 5000 })
  if (!orderLimit.allowed) return publicOrder(order)
  const globalLimit = await consumeRateLimit(`billing:lantu:poll:global:${method}`, { limit: 30, windowMs: 5000 })
  if (!globalLimit.allowed) return publicOrder(order)
  const data = record(await lantuRequest(method, 'get_pay_order', { out_trade_no: orderNo }))
  if (String(data.pay_status) !== '1') return publicOrder(order)
  if (data.out_trade_no !== orderNo) throw new BillingError('返回订单号不匹配', 502)
  await fulfillLantu(data, method)
  return publicOrder(await prisma.paymentOrder.findUniqueOrThrow({
    where: { id: order.id },
    include: { plan: { select: { slug: true, name: true } } },
  }))
}

export async function afdianWebhook(body: unknown) {
  const event = record(record(body).data)
  const trade = text(record(event.order).out_trade_no)
  if (event.type !== 'order' || !/^[a-z\d_-]{1,80}$/i.test(trade) || !billingChannels().afdian) {
    throw new BillingError('爱发电通知无效', 403)
  }
  const params = JSON.stringify({ out_trade_no: trade })
  const ts = Math.floor(Date.now() / 1000)
  const user_id = env.AFDIAN_USER_ID!
  const sign = md5(`${env.AFDIAN_TOKEN}params${params}ts${ts}user_id${user_id}`)
  const result = await providerJson('https://afdian.com/api/open/query-order', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ params, ts, user_id, sign }),
  })
  const list = record(result.data).list
  const paid = result.ec === 200 && Array.isArray(list)
    ? list.map(record).find(order => order.out_trade_no === trade && order.status === 2) : null
  if (!paid) throw new BillingError('爱发电支付尚未核实', 403)
  const orderNo = text(paid.custom_order_id) || text(paid.remark)
  const order = await prisma.paymentOrder.findUnique({ where: { orderNo }, include: { plan: true } })
  if (!order || !order.plan || paid.plan_id !== afdianPlan(order.plan.slug)) throw new BillingError('爱发电套餐不匹配', 409)
  await fulfillOrder(orderNo, 'AFDIAN', 'AFDIAN', trade, amountFen(paid.total_amount), order.planId ?? undefined)
}

export function redemptionCodeHash(code: string) {
  return createHash('sha256').update(code.trim().toUpperCase()).digest('hex')
}

export async function redeemCode(userId: number, code: string) {
  const codeHash = redemptionCodeHash(code)
  return prisma.$transaction(async tx => {
    await lockAiAccount(tx, userId)
    const now = new Date()
    const claimed = await tx.redemptionCode.updateMany({
      where: { codeHash, usedAt: null, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      data: { usedAt: now, usedByUserId: userId },
    })
    if (!claimed.count) throw new BillingError('兑换码无效或已使用', 409)
    const redemption = await tx.redemptionCode.findUniqueOrThrow({ where: { codeHash } })
    await activateSubscriptionForUser({ ...redemption, userId, source: 'REDEEM_CODE' }, tx)
    if (redemption.planId) {
      await tx.paymentOrder.create({ data: {
        orderNo: 'KT' + randomBytes(14).toString('hex').toUpperCase(), userId, channel: 'REDEEM_CODE', amountFen: 0,
        purpose: 'SUBSCRIPTION', planId: redemption.planId, status: 'PAID', paidAt: now,
      } })
    }
  })
}

export async function submitPayerNote(userId: number, orderNo: string, payerNote: string) {
  const result = await prisma.paymentOrder.updateMany({
    where: { orderNo, userId, channel: 'MANUAL_QR', status: 'PENDING' }, data: { payerNote },
  })
  if (!result.count) throw new BillingError('待审核订单不存在', 404)
}

export async function confirmManualOrder(adminId: number, orderNo: string) {
  if (!await prisma.user.count({ where: { id: adminId, roles: { some: { value: 'R:ROOT' } } } })) {
    throw new BillingError('禁止访问', 403)
  }
  await settleManualOrder(orderNo)
}

export async function settleManualOrder(orderNo: string) {
  const order = await prisma.paymentOrder.findUnique({ where: { orderNo } })
  if (!order || order.channel !== 'MANUAL_QR') throw new BillingError('订单不存在', 404)
  await fulfillOrder(orderNo, 'MANUAL_QR', 'MANUAL_QR', orderNo, order.amountFen)
}
