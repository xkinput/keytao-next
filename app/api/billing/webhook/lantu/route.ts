import { readLimitedText } from '@/lib/limitedJsonBody'
import { billingResponse } from '@/lib/services/billingHttp'
import { BillingError, lantuWebhook } from '@/lib/services/billingProviders'

export async function POST(request: Request) {
  return billingResponse(async () => {
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded') {
      throw new BillingError('回调格式无效', 415)
    }
    const params = new URLSearchParams(await readLimitedText(request, 8192))
    const fields = Object.fromEntries(params)
    if (Object.keys(fields).length !== params.size) throw new BillingError('回调参数重复')
    await lantuWebhook(fields)
    return new Response('SUCCESS')
  })
}
