import { createHash, createHmac } from 'node:crypto'
import { AppStoreServerAPIClient, Environment, SignedDataVerifier } from '@apple/app-store-server-library'
import { createRemoteJWKSet, importPKCS8, jwtVerify, SignJWT } from 'jose'
import { prisma } from '@/lib/prisma'
import { ensureDefaultSubscriptionPlans, lockAiAccount } from './aiEntitlement'
import { BillingError, providerJson, record, text } from './billingProviders'

const env = process.env
const hash = (value: string) => createHash('sha256').update(value).digest('hex')

export function storeAccountTokens(userId: number) {
  const key = env.BILLING_ACCOUNT_TOKEN_KEY
  if (!key) return null
  const value = createHmac('sha256', key).update(`keytao:${userId}`).digest('hex')
  return {
    apple: `${value.slice(0, 8)}-${value.slice(8, 12)}-4${value.slice(13, 16)}-a${value.slice(17, 20)}-${value.slice(20, 32)}`,
    google: value,
  }
}

type StorePurchase = {
  source: 'APPLE_IAP' | 'GOOGLE_PLAY'
  chain: string
  trade: string
  product: string
  accountToken: string
  expiresAt: Date
  observedAt: number
  active: boolean
  revoked: boolean
}

async function applyStorePurchase(purchase: StorePurchase, requestedUserId?: number) {
  const { source, chain, trade, product, accountToken, expiresAt, observedAt, revoked } = purchase
  if (!chain || !trade || !product || !Number.isFinite(expiresAt.getTime()) || !Number.isFinite(observedAt)) {
    throw new BillingError('商店交易资料不完整')
  }
  const externalSubId = hash(`${source}:${chain}`)
  const providerTradeNo = `${source}:${hash(trade)}`
  const storeKey = source === 'APPLE_IAP' ? 'apple' : 'google'
  if (requestedUserId !== undefined && (!accountToken || storeAccountTokens(requestedUserId)?.[storeKey] !== accountToken)) {
    throw new BillingError('交易与当前账号不匹配', 403)
  }
  await ensureDefaultSubscriptionPlans()
  return prisma.$transaction(async tx => {
    const anchor = await tx.paymentOrder.findUnique({ where: { orderNo: externalSubId } })
    const userId = requestedUserId ?? anchor?.userId
    if (!userId) return
    await lockAiAccount(tx, userId)
    const currentAnchor = await tx.paymentOrder.findUnique({ where: { orderNo: externalSubId } })
    if (currentAnchor && currentAnchor.userId !== userId) throw new BillingError('交易已绑定另一账号', 409)
    const metadata = record(currentAnchor?.rawMetadata)
    if (typeof metadata.observedAt === 'number' && metadata.observedAt > observedAt) return
    if (source === 'APPLE_IAP' && purchase.active && expiresAt.getTime() < Date.parse(text(metadata.expiresAt))) return
    if (currentAnchor?.status === 'REFUNDED' && currentAnchor.providerTradeNo === providerTradeNo
      && !revoked && metadata.observedAt === observedAt) return
    if (!purchase.active && !currentAnchor) throw new BillingError('商店交易未生效', 409)
    const plan = await tx.subscriptionPlan.findFirst({
      where: { tier: { in: ['lite', 'pro', 'max'] }, [source === 'APPLE_IAP' ? 'appleProductId' : 'googleProductId']: product },
    })
    if (!plan) throw new BillingError('商店商品未绑定套餐', 404)
    const status = revoked ? 'REFUNDED' as const : 'PAID' as const
    const rawMetadata = { observedAt, expiresAt: expiresAt.toISOString() }
    await tx.paymentOrder.upsert({
      where: { orderNo: externalSubId },
      create: { orderNo: externalSubId, userId, planId: plan.id, channel: source,
        amountFen: plan.priceFen, status, providerTradeNo, paidAt: new Date(), rawMetadata },
      update: { planId: plan.id, status, providerTradeNo, rawMetadata },
    })
    const existing = await tx.userSubscription.findUnique({ where: { userId } })
    const sameSubscription = existing?.source === source && existing.externalSubId === externalSubId
    if (!purchase.active) {
      if (sameSubscription) await tx.userSubscription.update({
        where: { userId }, data: { status: revoked ? 'REVOKED' : 'EXPIRED', expiresAt },
      })
      return
    }
    if (!sameSubscription && existing?.status === 'ACTIVE' && (!existing.expiresAt || existing.expiresAt > expiresAt)) return
    const data = { planId: plan.id, tier: plan.tier, status: 'ACTIVE' as const, source, externalSubId, expiresAt }
    await tx.userSubscription.upsert({ where: { userId },
      create: { userId, startsAt: new Date(), ...data },
      update: { ...data, ...(!sameSubscription && { startsAt: new Date() }) },
    })
  })
}

function appleConfig() {
  const bundleId = env.APPLE_IAP_BUNDLE_ID
  const roots = env.APPLE_IAP_ROOT_CERTS?.split(',').map(cert => Buffer.from(cert, 'base64'))
  const environment = env.APPLE_IAP_ENVIRONMENT === 'sandbox' ? Environment.SANDBOX : Environment.PRODUCTION
  const appId = Number(env.APPLE_IAP_APP_ID)
  if (!bundleId || !roots?.length || !env.BILLING_ACCOUNT_TOKEN_KEY
    || (environment === Environment.PRODUCTION && (!Number.isSafeInteger(appId) || appId < 1))) {
    throw new BillingError('Apple 支付未配置', 503)
  }
  return { bundleId, environment, verifier: new SignedDataVerifier(roots, true, environment, bundleId, appId || undefined) }
}

async function appleTransaction(config: ReturnType<typeof appleConfig>, jws: string) {
  if (!jws) throw new BillingError('缺少 Apple 签名交易')
  return config.verifier.verifyAndDecodeTransaction(jws)
    .catch(() => { throw new BillingError('Apple 签名交易验证失败', 403) })
}

function applePurchase(tx: Awaited<ReturnType<typeof appleTransaction>>, observedAt = tx.signedDate ?? 0): StorePurchase {
  const expiresAt = new Date(tx.expiresDate ?? NaN)
  const revoked = Boolean(tx.revocationDate)
  return {
    source: 'APPLE_IAP', chain: tx.originalTransactionId ?? '', trade: tx.transactionId ?? '',
    product: tx.productId ?? '', expiresAt, observedAt, revoked,
    accountToken: tx.appAccountToken?.toLowerCase() ?? '',
    active: !revoked && expiresAt.getTime() > Date.now() && !tx.isUpgraded,
  }
}

export async function verifyApple(userId: number, jws: string) {
  const config = appleConfig()
  let transaction = await appleTransaction(config, jws)
  const { APPLE_IAP_ISSUER_ID: issuer, APPLE_IAP_KEY_ID: keyId, APPLE_IAP_PRIVATE_KEY: key } = env
  if (issuer && keyId && key && transaction.transactionId) {
    const client = new AppStoreServerAPIClient(key.replace(/\\n/g, '\n'), keyId, issuer, config.bundleId, config.environment)
    const verified = await client.getTransactionInfo(transaction.transactionId)
    transaction = await appleTransaction(config, verified.signedTransactionInfo ?? '')
  }
  await applyStorePurchase(applePurchase(transaction), userId)
}

export async function appleWebhook(jws: string) {
  const config = appleConfig()
  const notification = await config.verifier.verifyAndDecodeNotification(jws)
    .catch(() => { throw new BillingError('Apple 通知签名无效', 403) })
  if (!notification.data?.signedTransactionInfo) return
  if (!['SUBSCRIBED', 'DID_RENEW', 'EXPIRED', 'GRACE_PERIOD_EXPIRED', 'REFUND', 'REVOKE', 'REFUND_REVERSED']
    .includes(notification.notificationType ?? '')) return
  const tx = await appleTransaction(config, notification.data.signedTransactionInfo)
  const purchase = applePurchase(tx, notification.signedDate)
  if (!purchase.active) {
    const anchor = await prisma.paymentOrder.findUnique({ where: { orderNo: hash(`APPLE_IAP:${purchase.chain}`) } })
    if (anchor?.providerTradeNo !== `APPLE_IAP:${hash(purchase.trade)}`) return
  }
  await applyStorePurchase(purchase)
}

async function googlePurchase(token: string) {
  const packageName = env.GOOGLE_PLAY_PACKAGE_NAME
  if (!packageName || !env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || !env.BILLING_ACCOUNT_TOKEN_KEY) {
    throw new BillingError('Google Play 支付未配置', 503)
  }
  if (!token || token.length > 2048) throw new BillingError('购买令牌无效')
  const service = record(JSON.parse(env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON))
  const oauth = 'https://oauth2.googleapis.com/token'
  const privateKey = await importPKCS8(text(service.private_key), 'RS256')
  const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/androidpublisher' })
    .setProtectedHeader({ alg: 'RS256' }).setIssuer(text(service.client_email)).setAudience(oauth)
    .setIssuedAt().setExpirationTime('5m').sign(privateKey)
  const access = await providerJson(oauth, { method: 'POST', body: new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion,
  }) })
  const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(packageName)}`
  const purchase = await providerJson(`${base}/purchases/subscriptionsv2/tokens/${encodeURIComponent(token)}`, {
    headers: { Authorization: `Bearer ${text(access.access_token)}` },
  })
  const items = Array.isArray(purchase.lineItems) ? purchase.lineItems.map(record)
    .filter(item => item.latestSuccessfulOrderId && item.expiryTime) : []
  if (items.length !== 1) throw new BillingError('Google Play 交易缺少唯一订阅商品')
  const item = items[0]
  const expiresAt = new Date(text(item.expiryTime))
  const state = text(purchase.subscriptionState)
  const active = ['SUBSCRIPTION_STATE_ACTIVE', 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD', 'SUBSCRIPTION_STATE_CANCELED']
    .includes(state) && expiresAt.getTime() > Date.now()
  const product = text(item.productId)
  return {
    source: 'GOOGLE_PLAY' as const, chain: token, trade: text(item.latestSuccessfulOrderId),
    product, expiresAt, observedAt: Date.now(), active,
    revoked: false, accountToken: text(record(purchase.externalAccountIdentifiers).obfuscatedExternalAccountId),
    async acknowledge() {
      if (!active || purchase.acknowledgementState !== 'ACKNOWLEDGEMENT_STATE_PENDING') return
      const response = await fetch(`${base}/purchases/subscriptions/${encodeURIComponent(product)}/tokens/${encodeURIComponent(token)}:acknowledge`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { Authorization: `Bearer ${text(access.access_token)}`, 'Content-Type': 'application/json' },
        body: '{}',
      })
      if (!response.ok) throw new BillingError('Google Play 购买确认暂不可用', 502)
    },
  }
}

export async function verifyGoogle(userId: number, token: string) {
  const purchase = await googlePurchase(token)
  await applyStorePurchase(purchase, userId)
  await purchase.acknowledge()
}

const googleJwks = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'), { timeoutDuration: 5000 })
export async function googleWebhook(authorization: string, body: unknown) {
  const audience = env.GOOGLE_PLAY_RTDN_AUDIENCE
  const email = env.GOOGLE_PLAY_RTDN_SERVICE_ACCOUNT
  if (!audience || !email) throw new BillingError('Google Play 通知未配置', 503)
  const auth = await jwtVerify(authorization.replace(/^Bearer /i, ''), googleJwks, {
    issuer: ['accounts.google.com', 'https://accounts.google.com'], audience, algorithms: ['RS256'],
  }).catch(() => null)
  if (auth?.payload.email !== email || auth.payload.email_verified !== true) throw new BillingError('Google Play 通知认证失败', 403)
  const message = text(record(record(body).message).data)
  const event = record(JSON.parse(Buffer.from(message, 'base64').toString('utf8')))
  if (event.packageName !== env.GOOGLE_PLAY_PACKAGE_NAME) throw new BillingError('Google Play 应用不匹配', 403)
  const notice = record(event.subscriptionNotification)
  const token = text(notice.purchaseToken)
  if (!token) return
  const purchase = await googlePurchase(token)
  await applyStorePurchase({ ...purchase, revoked: !purchase.active && notice.notificationType === 12 })
}
