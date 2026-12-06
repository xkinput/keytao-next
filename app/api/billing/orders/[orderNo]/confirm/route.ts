import { billingJson, billingResponse, billingUser } from '@/lib/services/billingHttp'
import { confirmManualOrder } from '@/lib/services/billingProviders'

export async function POST(request: Request, { params }: { params: Promise<{ orderNo: string }> }) {
  return billingResponse(async () => {
    await confirmManualOrder(await billingUser(request), (await params).orderNo)
    return billingJson({ ok: true })
  })
}
