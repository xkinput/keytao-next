import { billingBody, billingJson, billingResponse } from '@/lib/services/billingHttp'
import { text } from '@/lib/services/billingProviders'
import { appleWebhook } from '@/lib/services/storeBilling'

export async function POST(request: Request) {
  return billingResponse(async () => {
    await appleWebhook(text((await billingBody(request)).signedPayload))
    return billingJson({ ok: true })
  })
}
