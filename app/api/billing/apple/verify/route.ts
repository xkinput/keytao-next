import { billingBody, billingJson, billingResponse, billingUser } from '@/lib/services/billingHttp'
import { BillingError, text } from '@/lib/services/billingProviders'
import { verifyApple } from '@/lib/services/storeBilling'
import { consumeRateLimit } from '@/lib/sharedRateLimit'

export async function POST(request: Request) {
  return billingResponse(async () => {
    const userId = await billingUser(request)
    const limit = await consumeRateLimit(`billing:apple:verify:${userId}`, { limit: 10, windowMs: 60_000 })
    if (!limit.allowed) throw new BillingError('请求过于频繁', 429)
    await verifyApple(userId, text((await billingBody(request)).signedTransactionInfo))
    return billingJson({ ok: true })
  })
}
