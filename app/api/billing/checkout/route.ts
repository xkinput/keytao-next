import { billingBody, billingJson, billingResponse, billingUser } from '@/lib/services/billingHttp'
import { BillingError, checkout, text } from '@/lib/services/billingProviders'
import { consumeRateLimit } from '@/lib/sharedRateLimit'

export async function POST(request: Request) {
  return billingResponse(async () => {
    const userId = await billingUser(request)
    const { planSlug, channel } = await billingBody(request)
    const limit = await consumeRateLimit(`billing:checkout:${userId}`, { limit: 10, windowMs: 60_000 })
    if (!limit.allowed) throw new BillingError('请求过于频繁', 429)
    return billingJson(await checkout(userId, text(planSlug), text(channel)), 201)
  })
}
