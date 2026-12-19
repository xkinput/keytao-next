import { adminBilling } from '@/lib/services/adminBilling'
import { syncXorpayOrder } from '@/lib/services/billingProviders'

export function POST(request: Request, { params }: { params: Promise<{ orderNo: string }> }) {
  return adminBilling(async () => {
    const order = await syncXorpayOrder((await params).orderNo)
    return { ok: true, order }
  }, request)
}
