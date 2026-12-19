import { readLimitedText } from '@/lib/limitedJsonBody'
import { extractClientIp, hashIp } from '@/lib/services/aiPredictGuard'
import { billingResponse } from '@/lib/services/billingHttp'
import { BillingError, xorpayWebhook } from '@/lib/services/billingProviders'
import { consumeRateLimit } from '@/lib/sharedRateLimit'

export async function POST(request: Request) {
  return billingResponse(async () => {
    const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
    if (contentType !== 'application/x-www-form-urlencoded') {
      throw new BillingError('回调格式无效', 415)
    }
    const ip = extractClientIp(request)
    if (ip) {
      const limit = await consumeRateLimit(`billing:webhook:xorpay:ip:${hashIp(ip)}`, { limit: 60, windowMs: 60_000 })
      if (!limit.allowed) throw new BillingError('请求过于频繁', 429)
    }
    const params = new URLSearchParams(await readLimitedText(request, 16 * 1024))
    const fields = Object.fromEntries(params)
    if (Object.keys(fields).length !== params.size) throw new BillingError('回调参数重复')
    await xorpayWebhook(fields)
    return new Response('ok', { status: 200 })
  })
}
