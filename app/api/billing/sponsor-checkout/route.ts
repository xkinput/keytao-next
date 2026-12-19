import { billingBody, billingJson, billingResponse, billingUser } from '@/lib/services/billingHttp'
import { BillingError, sponsorCheckout, text } from '@/lib/services/billingProviders'
import { consumeRateLimit } from '@/lib/sharedRateLimit'

export async function POST(request: Request) {
  return billingResponse(async () => {
    const userId = await billingUser(request)
    const body = await billingBody(request)
    const limit = await consumeRateLimit(`billing:sponsor:${userId}`, { limit: 10, windowMs: 60_000 })
    if (!limit.allowed) throw new BillingError('请求过于频繁', 429)
    const rawAmount = typeof body.amountYuan === 'number' ? body.amountYuan : Number(text(body.amountYuan))
    const channel = text(body.channel)
    const message = text(body.message)
    return billingJson(await sponsorCheckout(userId, rawAmount, channel, message), 201)
  })
}
