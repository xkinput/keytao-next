import { billingBody, billingJson, billingResponse } from '@/lib/services/billingHttp'
import { afdianWebhook } from '@/lib/services/billingProviders'

export async function POST(request: Request) {
  return billingResponse(async () => {
    await afdianWebhook(await billingBody(request))
    return billingJson({ ec: 200, em: '' })
  })
}
