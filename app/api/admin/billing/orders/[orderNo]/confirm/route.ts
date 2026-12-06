import { adminBilling } from '@/lib/services/adminBilling'
import { settleManualOrder } from '@/lib/services/billingProviders'

export function POST(request: Request, { params }: { params: Promise<{ orderNo: string }> }) {
  return adminBilling(async () => {
    await settleManualOrder((await params).orderNo)
    return { ok: true }
  }, request)
}
