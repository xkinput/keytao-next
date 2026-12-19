import { timingSafeEqual } from 'node:crypto'
import { extractClientIp, hashIp } from '@/lib/services/aiPredictGuard'
import { billingBody, billingJson, billingResponse } from '@/lib/services/billingHttp'
import { afdianWebhook, BillingError } from '@/lib/services/billingProviders'
import { consumeRateLimit } from '@/lib/sharedRateLimit'

function verifyWebhookSecret(request: Request) {
  const expected = process.env.AFDIAN_WEBHOOK_SECRET?.trim()
  if (!expected) return
  const provided = new URL(request.url).searchParams.get('secret') ?? ''
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new BillingError('爱发电通知鉴权失败', 403)
  }
}

export async function POST(request: Request) {
  return billingResponse(async () => {
    verifyWebhookSecret(request)
    const ip = extractClientIp(request)
    if (ip) {
      const limit = await consumeRateLimit(`billing:webhook:afdian:ip:${hashIp(ip)}`, { limit: 30, windowMs: 60_000 })
      if (!limit.allowed) throw new BillingError('请求过于频繁', 429)
    }
    await afdianWebhook(await billingBody(request))
    return billingJson({ ec: 200, em: '' })
  })
}
