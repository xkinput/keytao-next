import { adminRootBilling, billingAuditLog } from '@/lib/services/adminBilling'
import { settleManualOrder } from '@/lib/services/billingProviders'

export function POST(request: Request, { params }: { params: Promise<{ orderNo: string }> }) {
  return adminRootBilling(async adminId => {
    const { orderNo } = await params
    await settleManualOrder(orderNo)
    billingAuditLog('order.confirm', { adminId, orderNo })
    return { ok: true }
  }, request)
}
