import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { PaymentChannel, PaymentOrder, SubscriptionPlan, SubscriptionSource } from '@prisma/client'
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
  const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(5000) })
  if (!response.ok) throw new BillingError('支付服务暂不可用', 502)
  return record(await response.json())
}

const md5 = (value: string) => createHash('md5').update(value).digest('hex')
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

type Checkout = Pick<PaymentOrder, 'checkoutUrl' | 'qrCodeUrl'>
type Provider = { enabled: () => boolean; checkout: (order: PaymentOrder, plan: SubscriptionPlan) => Promise<Partial<Checkout>> }
function lantuProvider(method: 'wxpay' | 'alipay'): Provider {
  return {
    enabled: () => method === 'wxpay' ? billingChannels().lantuWechat : billingChannels().lantuAlipay,
    async checkout(order, plan) {
      const result = await lantuRequest(method, 'native', {
        out_trade_no: order.orderNo, total_fee: (order.amountFen / 100).toFixed(2),
        body: plan.name, notify_url: env.LANTU_NOTIFY_URL!,
      })
      const qrCodeUrl = method === 'alipay' ? text(result) : text(record(result).QRcode_url)
      if (!qrCodeUrl) throw new BillingError('支付服务未返回二维码', 502)
      return { checkoutUrl: text(record(result).code_url) || null, qrCodeUrl }
    },
  }
}

const checkoutProviders = {
  LANTU_WECHAT: lantuProvider('wxpay'),
  LANTU_ALIPAY: lantuProvider('alipay'),
  AFDIAN: {
    enabled: () => billingChannels().afdian,
    async checkout(order, plan) {
      const planId = afdianPlan(plan.slug)
      if (!planId) throw new BillingError('此套餐未配置爱发电支付')
      const url = new URL('https://afdian.com/order/create')
      url.search = new URLSearchParams({ user_id: env.AFDIAN_USER_ID!, plan_id: planId,
        custom_order_id: order.orderNo, remark: order.orderNo }).toString()
      return { checkoutUrl: url.href }
    },
  },
  MANUAL_QR: {
    enabled: () => billingChannels().manualQr.enabled,
    async checkout() { return {} },
  },
} satisfies Record<string, Provider>

export function publicOrder({ orderNo, channel, amountFen, status, checkoutUrl, qrCodeUrl, payerNote, paidAt, createdAt }: PaymentOrder) {
  return { orderNo, channel, amountFen, status, checkoutUrl, qrCodeUrl, payerNote, paidAt, createdAt,
    ...(channel === 'MANUAL_QR' && { memo: orderNo, ...billingChannels().manualQr }) }
}

const PENDING_ORDER_TTL_MS = 24 * 60 * 60 * 1000
const MANUAL_ORDER_TTL_MS = 72 * 60 * 60 * 1000
const MAX_PENDING_ORDERS_PER_USER = 10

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
  const order = await prisma.paymentOrder.create({
    data: { orderNo: 'KT' + randomBytes(key === 'MANUAL_QR' ? 6 : 14).toString('hex').toUpperCase(),
      userId, planId: plan.id, amountFen: plan.priceFen, channel: key },
  })
  const result = await provider.checkout(order, plan)
  return publicOrder(await prisma.paymentOrder.update({ where: { id: order.id }, data: result }))
}

export async function fulfillOrder(orderNo: string, channel: PaymentChannel, source: SubscriptionSource, trade: string, amount: number, expectedPlanId?: number) {
  if (!trade) throw new BillingError('缺少支付流水号')
  return prisma.$transaction(async tx => {
    const order = await tx.paymentOrder.findUnique({ where: { orderNo }, include: { plan: true } })
    if (!order || order.channel !== channel || order.amountFen !== amount
      || (expectedPlanId !== undefined && order.planId !== expectedPlanId)) throw new BillingError('支付与订单不匹配', 409)
    const providerTradeNo = `${source}:${trade}`
    await lockAiAccount(tx, order.userId)
    const changed = await tx.paymentOrder.updateMany({
      where: { id: order.id, status: 'PENDING' },
      data: { status: 'PAID', providerTradeNo, paidAt: new Date() },
    })
    if (changed.count) {
      await activateSubscriptionForUser({ userId: order.userId, planId: order.planId, source }, tx)
    } else if (!await tx.paymentOrder.count({ where: { id: order.id, providerTradeNo, status: 'PAID' } })) {
      throw new BillingError('订单状态冲突', 409)
    }
  })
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

export async function userOrder(userId: number, orderNo: string) {
  const order = await prisma.paymentOrder.findFirst({ where: { userId, orderNo } })
  if (!order) throw new BillingError('订单不存在', 404)
  const method = lantuMethod(order.channel)
  if (!method || order.status !== 'PENDING') return publicOrder(order)
  const orderLimit = await consumeRateLimit(`billing:lantu:poll:order:${order.orderNo}`, { limit: 1, windowMs: 5000 })
  if (!orderLimit.allowed) return publicOrder(order)
  const globalLimit = await consumeRateLimit(`billing:lantu:poll:global:${method}`, { limit: 30, windowMs: 5000 })
  if (!globalLimit.allowed) return publicOrder(order)
  const data = record(await lantuRequest(method, 'get_pay_order', { out_trade_no: orderNo }))
  if (String(data.pay_status) !== '1') return publicOrder(order)
  if (data.out_trade_no !== orderNo) throw new BillingError('返回订单号不匹配', 502)
  await fulfillLantu(data, method)
  return publicOrder(await prisma.paymentOrder.findUniqueOrThrow({ where: { id: order.id } }))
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
  if (!order || paid.plan_id !== afdianPlan(order.plan.slug)) throw new BillingError('爱发电套餐不匹配', 409)
  await fulfillOrder(orderNo, 'AFDIAN', 'AFDIAN', trade, amountFen(paid.total_amount), order.planId)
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
        orderNo: 'KT' + randomBytes(14).toString('hex'), userId, channel: 'REDEEM_CODE', amountFen: 0,
        planId: redemption.planId, status: 'PAID', paidAt: now,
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
