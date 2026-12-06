import { billingBody, billingJson, billingResponse, billingUser } from '@/lib/services/billingHttp'
import { BillingError, redeemCode, text } from '@/lib/services/billingProviders'
import { consumeRateLimit } from '@/lib/sharedRateLimit'

export async function POST(request: Request) {
  return billingResponse(async () => {
    const userId = await billingUser(request)
    const limit = await consumeRateLimit(`billing:redeem:${userId}`, { limit: 8, windowMs: 60_000 })
    if (!limit.allowed) throw new BillingError('请求过于频繁', 429)
    const code = text((await billingBody(request)).code)
    if (!/^[a-z\d-]{6,128}$/i.test(code.trim())) throw new BillingError('兑换码无效')
    await redeemCode(userId, code)
    return billingJson({ ok: true })
  })
}
