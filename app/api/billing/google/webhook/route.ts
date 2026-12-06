import { billingBody, billingJson, billingResponse } from '@/lib/services/billingHttp'
import { googleWebhook } from '@/lib/services/storeBilling'

export async function POST(request: Request) {
  return billingResponse(async () => {
    await googleWebhook(request.headers.get('authorization') ?? '', await billingBody(request))
    return billingJson({ ok: true })
  })
}
