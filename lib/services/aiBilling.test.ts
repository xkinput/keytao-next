import { createHash, randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { generateKeyPair, exportPKCS8 } from 'jose'
import { prisma } from '@/lib/prisma'
import { POST as appleVerifyRoute } from '@/app/api/billing/apple/verify/route'
import { POST as googleVerifyRoute } from '@/app/api/billing/google/verify/route'
import {
  activateSubscriptionForUser, checkAndConsumeAiQuota, claimFreeTrial,
  ensureDefaultSubscriptionPlans, getUserAiEntitlement, recordAiUsageTokens, refundAiQuota,
} from './aiEntitlement'
import { listAdminUsers, updateAdminSubscription } from './adminBilling'
import { extractClientIp } from './aiPredictGuard'
import {
  afdianWebhook, lantuWebhook, redeemCode, signLantu, signXorpay,
  sponsorCheckout, syncXorpayOrder, verifyLantu, verifyXorpayCallback, xorpayWebhook,
} from './billingProviders'
import { verifyApple, verifyGoogle, storeAccountTokens } from './storeBilling'

const { appleTransaction, getSession } = vi.hoisted(() => ({ appleTransaction: vi.fn(), getSession: vi.fn() }))
vi.mock('@/lib/auth', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/auth')>(), getSession,
}))
vi.mock('@apple/app-store-server-library', async importOriginal => ({
  ...await importOriginal<typeof import('@apple/app-store-server-library')>(),
  SignedDataVerifier: class { verifyAndDecodeTransaction = appleTransaction },
}))

const date = new Date('2026-12-06T06:30:00Z')
const day = 86_400_000
const dateKey = '2026-12-06'
const userIds: number[] = []
const codes: string[] = []
const random = () => randomUUID().replace(/-/g, '').toUpperCase()

function lantuFields(orderNo: string, trade: string) {
  const fields = { code: '0', timestamp: '1669518774', mch_id: 'test-merchant', order_no: trade,
    out_trade_no: orderNo, pay_no: 'provider-payment', total_fee: '6.00' }
  return { ...fields, pay_channel: 'wxpay', sign: signLantu(fields, 'fixture-key') }
}

it('ignores spoofed CF-Connecting-IP and x-vercel-forwarded-for unless their platform env is set', () => {
  const req = new Request('http://localhost/api/ai/predict', {
    headers: {
      'cf-connecting-ip': '198.51.100.9',
      'x-vercel-forwarded-for': '203.0.113.5, 10.0.0.1',
      'x-real-ip': '192.0.2.8',
    },
  })
  vi.stubEnv('VERCEL', '')
  expect(extractClientIp(req)).toBe('192.0.2.8')
  vi.stubEnv('VERCEL', '1')
  expect(extractClientIp(req)).toBe('203.0.113.5')
  vi.stubEnv('TRUST_CLOUDFLARE_IP', '1')
  expect(extractClientIp(req)).toBe('198.51.100.9')
  vi.unstubAllEnvs()
})

it('validates XorPay unified pay and callback MD5 lowercase signatures', () => {
  const secret = 'xorpay-test-secret'
  const paySign = signXorpay('KeyTao AI Pro (月付)', 'native', '12.00', 'KT100', 'https://keytao.rea.ink/api/billing/webhook/xorpay', secret)
  expect(paySign).toMatch(/^[a-f\d]{32}$/)
  const cbFields = {
    aoid: 'aoid-12345',
    order_id: 'KT100',
    pay_price: '12.00',
    pay_time: '2026-12-19 21:00:00',
    more: 'SUB:#1:rea',
  }
  const signed = { ...cbFields, sign: signXorpay(cbFields.aoid, cbFields.order_id, cbFields.pay_price, cbFields.pay_time, secret) }
  expect(verifyXorpayCallback(signed, secret)).toBe(true)
  expect(verifyXorpayCallback({ ...signed, pay_price: '0.01' }, secret)).toBe(false)
  expect(verifyXorpayCallback({ ...signed, sign: 'bad' }, secret)).toBe(false)
})

it('validates the documented Lantu callback fields and rejects amount tampering', () => {
  const fields = lantuFields('KT123', 'WX123')
  expect(fields.sign).toBe('AFE29EEE7BA0853FB4D19500C1B36AE7')
  expect(verifyLantu(fields, 'fixture-key')).toBe(true)
  expect(verifyLantu({ ...fields, total_fee: '12.00' }, 'fixture-key')).toBe(false)
  expect(verifyLantu({ ...fields, sign: '0' }, 'fixture-key')).toBe(false)
})

describe.runIf(process.env.KEYTAO_TEST_BILLING_DB === '1')('subscription billing on PostgreSQL', () => {
  beforeAll(async () => { await ensureDefaultSubscriptionPlans() })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  afterAll(async () => {
    await prisma.sponsor.deleteMany({ where: { userId: { in: userIds } } })
    await prisma.paymentOrder.deleteMany({ where: { userId: { in: userIds } } })
    await prisma.redemptionCode.deleteMany({ where: { codeHash: { in: codes } } })
    await prisma.subscriptionPlan.updateMany({
      where: { appleProductId: 'test.apple.lite', googleProductId: 'test.google.lite' },
      data: { appleProductId: null, googleProductId: null },
    })
    await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    await prisma.$disconnect()
  })

  async function user() {
    const { id } = await prisma.user.create({ data: { name: `billing-test-${random()}` } })
    userIds.push(id)
    return id
  }

  const plan = (slug: string) => prisma.subscriptionPlan.findUniqueOrThrow({ where: { slug } })

  it('claims a trial once under concurrency and expires after 72 hours', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(date)
    const userId = await user()
    expect(await checkAndConsumeAiQuota(userId, 'predict')).toMatchObject({ status: 403, body: { code: 'TRIAL_AVAILABLE' } })
    const claims = await Promise.all([claimFreeTrial(userId), claimFreeTrial(userId)])
    expect(claims.sort()).toEqual([false, true])
    expect(await getUserAiEntitlement(userId)).toMatchObject({ tier: 'trial', daysRemaining: 3,
      expiresAt: new Date(date.getTime() + 3 * day), canClaimTrial: false })
    const trialOrders = await prisma.paymentOrder.findMany({ where: { userId }, include: { plan: true } })
    expect(trialOrders).toHaveLength(1)
    expect(trialOrders[0]).toMatchObject({
      purpose: 'TRIAL',
      channel: 'TRIAL',
      amountFen: 0,
      status: 'PAID',
      plan: expect.objectContaining({ slug: 'trial' }),
    })
    expect(trialOrders[0].orderNo).toMatch(/^TR[0-9A-F]{24}$/)
    await prisma.aiUsageDaily.create({ data: { userId, dateKey, trialPredictCount: 149, predictCount: 149 } })
    const attempts = await Promise.all([checkAndConsumeAiQuota(userId, 'predict'), checkAndConsumeAiQuota(userId, 'predict')])
    expect(attempts.filter(result => result.allowed)).toHaveLength(1)
    expect(attempts.find(result => !result.allowed)).toMatchObject({ body: { code: 'DAILY_QUOTA_EXCEEDED', resetAt: new Date('2026-12-06T16:00:00Z') } })
    vi.setSystemTime(new Date(date.getTime() + day))
    await prisma.aiUsageDaily.create({ data: { userId, dateKey: '2026-12-07', trialPredictCount: 149, predictCount: 149 } })
    expect(await checkAndConsumeAiQuota(userId, 'predict')).toMatchObject({ allowed: true })
    vi.setSystemTime(new Date(date.getTime() + 2 * day))
    expect(await checkAndConsumeAiQuota(userId, 'predict')).toMatchObject({ status: 429, body: { code: 'TRIAL_EXHAUSTED' } })
    vi.setSystemTime(new Date(date.getTime() + 3 * day))
    expect(await checkAndConsumeAiQuota(userId, 'predict')).toMatchObject({ status: 403, body: { code: 'TRIAL_EXPIRED' } })
    expect(await getUserAiEntitlement(userId)).toMatchObject({
      status: 'NONE', trialExpired: true, startsAt: null, expiresAt: null, daysRemaining: 0,
    })
    expect(await claimFreeTrial(userId)).toBe(false)

    // Paid plan expiry reports EXPIRED without leaking stale active expiresAt, and revoked plan resets to NONE
    const lite = await plan('lite_monthly')
    await activateSubscriptionForUser({ userId, planId: lite.id, source: 'ADMIN_GRANT' })
    expect(await getUserAiEntitlement(userId)).toMatchObject({ status: 'ACTIVE', tier: 'lite' })
    vi.setSystemTime(new Date(date.getTime() + 40 * day))
    expect(await getUserAiEntitlement(userId)).toMatchObject({
      status: 'EXPIRED', trialExpired: false, startsAt: null, expiresAt: null, daysRemaining: 0,
    })
    await prisma.userSubscription.update({
      where: { userId },
      data: { tier: 'free', planId: null, status: 'REVOKED', expiresAt: null },
    })
    expect(await getUserAiEntitlement(userId)).toMatchObject({
      status: 'NONE', trialExpired: false, startsAt: null, expiresAt: null, daysRemaining: 0,
    })
  })

  it.each([['lite', 300, 500], ['pro', 1200, 2000], ['max', 3500, 6500]] as const)(
    'enforces the %s daily and monthly caps, then uses bonus credits once',
    async (tier, dailyPredict, monthlyTransform) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(date)
      const userId = await user()
      const { id: planId } = await plan(`${tier}_yearly`)
      await activateSubscriptionForUser({ userId, planId, source: 'ADMIN_GRANT', bonusTransform: 1 })
      await prisma.aiUsageDaily.createMany({ data: [
        { userId, dateKey, predictCount: dailyPredict },
        { userId, dateKey: '2026-12-01', transformCount: monthlyTransform },
      ] })
      expect(await checkAndConsumeAiQuota(userId, 'predict')).toMatchObject({ body: { code: 'DAILY_QUOTA_EXCEEDED' } })
      expect(await checkAndConsumeAiQuota(userId, 'transform')).toMatchObject({ allowed: true })
      expect(await checkAndConsumeAiQuota(userId, 'transform')).toMatchObject({ body: {
        code: 'MONTHLY_QUOTA_EXCEEDED', resetAt: new Date('2026-12-31T16:00:00Z'),
      } })
      expect((await getUserAiEntitlement(userId)).usage.bonus.transform).toBe(0)
    },
  )

  it('prorates cross-tier upgrades and lower-tier additions without arbitrage, while extending same-tier renewals', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(date)
    const userId = await user()
    const lite = await plan('lite_monthly')
    const pro = await plan('pro_monthly')
    // Same-tier renewal: 30 + 30 = 60 days Lite
    await activateSubscriptionForUser({ userId, planId: lite.id, source: 'ADMIN_GRANT' })
    await activateSubscriptionForUser({ userId, planId: lite.id, source: 'ADMIN_GRANT' })
    expect(await getUserAiEntitlement(userId)).toMatchObject({ tier: 'lite', daysRemaining: 60 })
    // Upgrade 60d Lite (¥12 value) -> Pro (¥12/30d): 60 * (600/1200) = 30d + 30d = 60d Pro
    await activateSubscriptionForUser({ userId, planId: pro.id, source: 'ADMIN_GRANT' })
    expect(await getUserAiEntitlement(userId)).toMatchObject({ tier: 'pro', daysRemaining: 60 })
    // Lower-tier purchase while Pro active: 30d Lite adds 30 * (600/1200) = 15d Pro -> 75d Pro (not 90d!)
    await activateSubscriptionForUser({ userId, planId: lite.id, source: 'ADMIN_GRANT' })
    expect(await getUserAiEntitlement(userId)).toMatchObject({ tier: 'pro', daysRemaining: 75 })
  })

  it('preserves full paid quota after same-day trial upgrade, avoids bonus double-deduction, and refunds failed calls', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(date)
    const userId = await user()
    await claimFreeTrial(userId)
    await prisma.aiUsageDaily.create({ data: { userId, dateKey, predictCount: 150, trialPredictCount: 150 } })
    const lite = await plan('lite_monthly')
    await activateSubscriptionForUser({ userId, planId: lite.id, source: 'ADMIN_GRANT', bonusPredict: 2 })
    // Trial usage on the same day must not eat newly purchased Lite quota
    const afterUpgrade = await getUserAiEntitlement(userId)
    expect(afterUpgrade.usage.remaining.dailyPredict).toBe(300)
    expect(afterUpgrade.usage.remaining.monthlyPredict).toBe(6000)
    // Consume one paid call then refund it (e.g. upstream 502)
    const consumed = await checkAndConsumeAiQuota(userId, 'predict')
    expect(consumed.allowed).toBe(true)
    if (!consumed.allowed) throw new Error('expected allowed')
    expect(consumed.source).toBe('plan')
    await refundAiQuota(userId, 'predict', consumed.dateKey, consumed.source)
    expect((await getUserAiEntitlement(userId)).usage.remaining.dailyPredict).toBe(300)
    // Exhaust daily paid quota (300) and verify bonus credit does not also consume monthly paid quota
    await prisma.aiUsageDaily.update({ where: { userId_dateKey: { userId, dateKey } }, data: { predictCount: 450 } })
    const bonusCall = await checkAndConsumeAiQuota(userId, 'predict')
    expect(bonusCall.allowed).toBe(true)
    if (!bonusCall.allowed) throw new Error('expected bonus allowed')
    expect(bonusCall.source).toBe('bonus')
    const afterBonus = await getUserAiEntitlement(userId)
    expect(afterBonus.usage.bonus.predict).toBe(1)
    expect(afterBonus.usage.bonus.predictUsed).toBe(1)
    expect(afterBonus.usage.bonus.predictTotal).toBe(2)
    expect(afterBonus.usage.remaining.monthlyPredict).toBe(5700)
    await refundAiQuota(userId, 'predict', bonusCall.dateKey, bonusCall.source)
    const afterRefund = await getUserAiEntitlement(userId)
    expect(afterRefund.usage.bonus.predict).toBe(2)
    expect(afterRefund.usage.bonus.predictUsed).toBe(0)
    expect(afterRefund.usage.bonus.predictTotal).toBe(2)
  })

  it('does not grant unlimited access via allowlist env or root role and tracks counts/tokens for subscribed users', async () => {
    const userId = await user()
    vi.stubEnv('AI_PREDICT_ALLOWED_USER_IDS', String(userId))
    expect(await checkAndConsumeAiQuota(userId, 'predict')).toMatchObject({ status: 403, body: { code: 'TRIAL_AVAILABLE' } })
    expect(await getUserAiEntitlement(userId)).toMatchObject({ isUnlimited: false, tier: 'free', status: 'NONE' })
    const lite = await plan('lite_monthly')
    await activateSubscriptionForUser({ userId, planId: lite.id, source: 'ADMIN_GRANT' })
    const result = await checkAndConsumeAiQuota(userId, 'predict')
    expect(result.allowed).toBe(true)
    if (!result.allowed) throw new Error('Missing quota reservation')
    await recordAiUsageTokens(userId, 'predict', 5, 2, result.dateKey)
    expect(await getUserAiEntitlement(userId)).toMatchObject({ isUnlimited: false, tier: 'lite', usage: { today: { predict: 1 } } })
    expect(await prisma.aiUsageDaily.findFirst({ where: { userId } })).toMatchObject({ predictPromptTokens: 5, predictCompletionTokens: 2 })

    // Global daily circuit breaker blocks upstream spend with 503 without charging user quota
    vi.stubEnv('AI_GLOBAL_DAILY_PREDICT_CAP', '1')
    expect(await checkAndConsumeAiQuota(userId, 'predict')).toMatchObject({
      allowed: false,
      status: 503,
      body: { code: 'GLOBAL_BUDGET_EXCEEDED' },
    })
    expect((await getUserAiEntitlement(userId)).usage.today.predict).toBe(1)
  })

  it('redeems a SHA-256 code only once across two accounts', async () => {
    const [first, second] = await Promise.all([user(), user()])
    const code = 'KT-' + random()
    const codeHash = createHash('sha256').update(code).digest('hex')
    codes.push(codeHash)
    await prisma.redemptionCode.create({ data: { codeHash, codePreview: code.slice(0, 7) + '-****', durationDays: 0, bonusPredict: 2 } })
    const result = await Promise.allSettled([redeemCode(first, code), redeemCode(second, code)])
    expect(result.filter(entry => entry.status === 'fulfilled')).toHaveLength(1)
    expect(await prisma.userSubscription.count({ where: { userId: { in: [first, second] }, bonusPredictBalance: 2 } })).toBe(1)
  })

  it('fulfills XorPay subscription and sponsor orders with secondary query verification and idempotency', async () => {
    const userId = await user()
    vi.stubEnv('XORPAY_AID', 'aid-test')
    vi.stubEnv('XORPAY_APP_SECRET', 'secret-test')
    vi.stubEnv('XORPAY_NOTIFY_URL', 'https://keytao.rea.ink/api/billing/webhook/xorpay')

    // 1. Subscription order via XorPay WeChat
    const subOrderNo = 'KT' + random()
    const subAoid = 'aoid-' + random()
    const { id: planId } = await plan('pro_monthly')
    await prisma.paymentOrder.create({
      data: {
        userId, orderNo: subOrderNo, purpose: 'SUBSCRIPTION', planId,
        channel: 'XORPAY_WECHAT', amountFen: 1200, xorpayAoid: subAoid, xorpayStatus: 'new',
      },
    })
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/api/pay/')) {
        return Response.json({ status: 'ok', aoid: 'aoid-sponsor-' + random(), info: { qr: 'https://qr.alipay.com/test' } })
      }
      if (url.includes(`/api/query/${subAoid}`)) {
        return Response.json({ status: 'success' })
      }
      return Response.json({ status: 'payed' })
    })
    vi.stubGlobal('fetch', fetchMock)

    const cb = {
      aoid: subAoid,
      order_id: subOrderNo,
      pay_price: '12.00',
      pay_time: '2026-12-19 21:15:00',
      more: `SUB:#${userId}:test`,
      detail: JSON.stringify({ transaction_id: 'wx-tx-1' }),
    }
    const signedCb = { ...cb, sign: signXorpay(cb.aoid, cb.order_id, cb.pay_price, cb.pay_time, 'secret-test') }
    await expect(xorpayWebhook({ ...signedCb, pay_price: '1.00' })).rejects.toMatchObject({ status: 403 })
    await Promise.all([xorpayWebhook(signedCb), xorpayWebhook(signedCb)])
    expect(await getUserAiEntitlement(userId)).toMatchObject({ tier: 'pro', daysRemaining: 30 })

    // 2. Sponsor order via XorPay Alipay -> auto-creates bound Sponsor record on sync
    const sponsorOrder = await sponsorCheckout(userId, 25, 'XORPAY_ALIPAY', '支持键道！')
    expect(sponsorOrder).toMatchObject({ purpose: 'SPONSOR', amountFen: 2500, channel: 'XORPAY_ALIPAY', status: 'PENDING' })
    const synced = await syncXorpayOrder(sponsorOrder.orderNo)
    expect(synced).toMatchObject({ status: 'PAID', xorpayStatus: 'payed' })
    const sponsors = await prisma.sponsor.findMany({ where: { userId } })
    expect(sponsors).toHaveLength(1)
    expect(sponsors[0]).toMatchObject({ amount: 25, channel: 'alipay', message: '支持键道！', userId })
  })

  it('fulfills a signed Lantu payment only once under concurrent delivery', async () => {
    const userId = await user()
    const orderNo = random()
    const { id: planId } = await plan('lite_monthly')
    await prisma.paymentOrder.create({ data: { userId, orderNo, planId, channel: 'LANTU_WECHAT', amountFen: 600 } })
    vi.stubEnv('LANTU_MCH_ID', 'test-merchant')
    vi.stubEnv('LANTU_API_KEY', 'fixture-key')
    const fields = lantuFields(orderNo, 'WX' + random())
    await expect(lantuWebhook({ ...fields, total_fee: '0.01' })).rejects.toMatchObject({ status: 403 })
    await Promise.all([lantuWebhook(fields), lantuWebhook(fields)])
    expect(await getUserAiEntitlement(userId)).toMatchObject({ tier: 'lite', daysRemaining: 30 })
  })

  it('fulfills Afdian only with an independently verified matching receipt', async () => {
    const userId = await user()
    const orderNo = random()
    const trade = random()
    const { id: planId } = await plan('lite_monthly')
    await prisma.paymentOrder.create({ data: { userId, orderNo, planId, channel: 'AFDIAN', amountFen: 600 } })
    vi.stubEnv('AFDIAN_USER_ID', 'merchant')
    vi.stubEnv('AFDIAN_TOKEN', 'fixture')
    vi.stubEnv('AFDIAN_PLAN_MAPPING', '{"lite_monthly":"test-plan"}')
    const event = { data: { type: 'order', order: { out_trade_no: trade, total_amount: '6.00' } } }
    const fetchMock = vi.fn().mockImplementationOnce(async () => Response.json({ ec: 200, data: { list: [] } }))
      .mockImplementation(async () => Response.json({ ec: 200, data: { list: [{
        out_trade_no: trade, status: 2, custom_order_id: orderNo, total_amount: '6.00', plan_id: 'test-plan',
      }] } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(afdianWebhook(event)).rejects.toMatchObject({ status: 403 })
    await Promise.all([afdianWebhook(event), afdianWebhook(event)])
    expect(await getUserAiEntitlement(userId)).toMatchObject({ tier: 'lite', daysRemaining: 30 })
  })

  it('rejects unsigned or foreign Apple transactions and honors the provider expiry', async () => {
    const userId = await user()
    vi.stubEnv('BILLING_ACCOUNT_TOKEN_KEY', 'fixture')
    vi.stubEnv('APPLE_IAP_BUNDLE_ID', 'org.keytao.test')
    vi.stubEnv('APPLE_IAP_ENVIRONMENT', 'sandbox')
    vi.stubEnv('APPLE_IAP_ROOT_CERTS', 'dGVzdA==')
    await prisma.subscriptionPlan.update({ where: { slug: 'lite_monthly' }, data: { appleProductId: 'test.apple.lite' } })
    const transaction = {
      transactionId: random(), originalTransactionId: random(), productId: 'test.apple.lite',
      expiresDate: Date.now() + 5 * day, signedDate: Date.now(), appAccountToken: storeAccountTokens(userId)?.apple,
    }
    appleTransaction.mockRejectedValueOnce(new Error('invalid signature'))
    await expect(verifyApple(userId, 'invalid')).rejects.toMatchObject({ status: 403 })
    appleTransaction.mockResolvedValue(transaction)
    await expect(verifyApple(await user(), 'foreign')).rejects.toMatchObject({ status: 403 })
    getSession.mockResolvedValue({ id: userId })
    const request = () => new Request('http://localhost/api/billing/apple/verify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signedTransactionInfo: 'signed' }),
    })
    const responses = await Promise.all([appleVerifyRoute(request()), appleVerifyRoute(request())])
    expect(responses.map(response => response.status)).toEqual([200, 200])
    expect(await getUserAiEntitlement(userId)).toMatchObject({
      tier: 'lite',
      expiresAt: new Date(transaction.expiresDate),
      storeAccountTokens: storeAccountTokens(userId),
    })
  })

  it('verifies Google Play via Android Publisher and binds the verified account', async () => {
    const userId = await user()
    vi.stubEnv('BILLING_ACCOUNT_TOKEN_KEY', 'fixture')
    vi.stubEnv('GOOGLE_PLAY_PACKAGE_NAME', 'org.keytao.test')
    const { privateKey } = await generateKeyPair('RS256', { extractable: true })
    vi.stubEnv('GOOGLE_PLAY_SERVICE_ACCOUNT_JSON', JSON.stringify({
      client_email: 'payments@example.test', private_key: await exportPKCS8(privateKey),
    }))
    await prisma.subscriptionPlan.update({ where: { slug: 'lite_monthly' }, data: { googleProductId: 'test.google.lite' } })
    const expiresAt = new Date(Date.now() + 4 * day)
    const fetchMock = vi.fn(async (url: string) => url.includes('oauth2.googleapis.com')
      ? Response.json({ access_token: 'fixture' })
      : Response.json({ subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE', acknowledgementState: 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
        externalAccountIdentifiers: { obfuscatedExternalAccountId: storeAccountTokens(userId)?.google },
        lineItems: [{ productId: 'test.google.lite', expiryTime: expiresAt.toISOString(), latestSuccessfulOrderId: 'GPA.TEST' }],
      }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(verifyGoogle(await user(), 'purchase-token')).rejects.toMatchObject({ status: 403 })
    getSession.mockResolvedValue({ id: userId })
    expect((await googleVerifyRoute(new Request('http://localhost/api/billing/google/verify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ purchaseToken: 'purchase-token' }),
    }))).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/purchases/subscriptionsv2/tokens/purchase-token'), expect.anything())
    expect(await getUserAiEntitlement(userId)).toMatchObject({ tier: 'lite', expiresAt })
  })

  it('computes identical remaining quotas in listAdminUsers and getUserAiEntitlement across all user states', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(date)

    const [trialActiveId, trialExhaustedId, upgradedId, proPackId, packOnlyId, expiredId, revokedId] =
      await Promise.all([user(), user(), user(), user(), user(), user(), user()])

    const lite = await plan('lite_monthly')
    const pro = await plan('pro_monthly')

    // 1. Active trial partially used
    await claimFreeTrial(trialActiveId)
    await prisma.aiUsageDaily.create({
      data: { userId: trialActiveId, dateKey, predictCount: 130, trialPredictCount: 130, transformCount: 1, trialTransformCount: 1 },
    })

    // 2. Trial exhausted across previous days (today = 0, total = 300)
    await claimFreeTrial(trialExhaustedId)
    await prisma.userSubscription.update({
      where: { userId: trialExhaustedId },
      data: { startsAt: new Date(date.getTime() - 2 * day), expiresAt: new Date(date.getTime() + day) },
    })
    await prisma.aiUsageDaily.createMany({
      data: [
        { userId: trialExhaustedId, dateKey: '2026-12-04', predictCount: 150, trialPredictCount: 150, transformCount: 6, trialTransformCount: 6 },
        { userId: trialExhaustedId, dateKey: '2026-12-05', predictCount: 150, trialPredictCount: 150 },
      ],
    })

    // 3. Trial used earlier in month + today, then upgraded to paid Lite
    await claimFreeTrial(upgradedId)
    await prisma.aiUsageDaily.createMany({
      data: [
        { userId: upgradedId, dateKey: '2026-12-05', predictCount: 150, trialPredictCount: 150 },
        { userId: upgradedId, dateKey, predictCount: 170, trialPredictCount: 150, transformCount: 11, trialTransformCount: 10 },
      ],
    })
    await activateSubscriptionForUser({ userId: upgradedId, planId: lite.id, source: 'ADMIN_GRANT' })

    // 4. Pro plan nearing monthly cap + bonus pack
    await activateSubscriptionForUser({ userId: proPackId, planId: pro.id, source: 'ADMIN_GRANT', bonusPredict: 500, bonusTransform: 80 })
    await prisma.aiUsageDaily.create({
      data: { userId: proPackId, dateKey: '2026-12-01', predictCount: 24950, transformCount: 1995 },
    })

    // 5. Pack-only user with partially used pack
    await activateSubscriptionForUser({ userId: packOnlyId, source: 'ADMIN_GRANT', bonusPredict: 3000, bonusTransform: 300 })
    await prisma.userSubscription.update({
      where: { userId: packOnlyId },
      data: { bonusPredictBalance: 1940, bonusPredictUsed: 1060, bonusTransformBalance: 264, bonusTransformUsed: 36 },
    })

    // 6. Expired paid plan with leftover pack
    await activateSubscriptionForUser({ userId: expiredId, planId: lite.id, source: 'ADMIN_GRANT', bonusPredict: 100 })
    await prisma.userSubscription.update({
      where: { userId: expiredId },
      data: { startsAt: new Date(date.getTime() - 40 * day), expiresAt: new Date(date.getTime() - 10 * day) },
    })

    // 7. Revoked user
    await activateSubscriptionForUser({ userId: revokedId, planId: lite.id, source: 'ADMIN_GRANT', bonusPredict: 200 })
    await updateAdminSubscription(revokedId, { revoke: true })

    const adminUsers = await listAdminUsers(date)
    const byId = new Map(adminUsers.map(item => [item.id, item]))
    const seededIds = [trialActiveId, trialExhaustedId, upgradedId, proPackId, packOnlyId, expiredId, revokedId]

    for (const id of seededIds) {
      const listed = byId.get(id)
      expect(listed).toBeDefined()
      const ent = await getUserAiEntitlement(id)
      expect(listed!.aiQuota).toEqual({
        today: {
          predict: {
            left: Math.min(ent.usage.remaining.dailyPredict, ent.usage.remaining.monthlyPredict),
            total: ent.usage.limits.dailyPredict,
          },
          transform: {
            left: Math.min(ent.usage.remaining.dailyTransform, ent.usage.remaining.monthlyTransform),
            total: ent.usage.limits.dailyTransform,
          },
        },
        period: {
          predict: { left: ent.usage.remaining.monthlyPredict, total: ent.usage.limits.monthlyPredict },
          transform: { left: ent.usage.remaining.monthlyTransform, total: ent.usage.limits.monthlyTransform },
          isTrial: ent.tier === 'trial',
        },
        pack: {
          predict: { left: ent.usage.bonus.predict, total: ent.usage.bonus.predictTotal },
          transform: { left: ent.usage.bonus.transform, total: ent.usage.bonus.transformTotal },
        },
      })
    }
  })
})
