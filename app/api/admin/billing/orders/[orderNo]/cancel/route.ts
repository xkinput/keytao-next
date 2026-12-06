import { prisma } from '@/lib/prisma'
import { adminBilling } from '@/lib/services/adminBilling'
import { BillingError } from '@/lib/services/billingProviders'

export function POST(request: Request, { params }: { params: Promise<{ orderNo: string }> }) {
  return adminBilling(async () => {
    const { orderNo } = await params
    const result = await prisma.paymentOrder.updateMany({
      where: { orderNo, channel: 'MANUAL_QR', status: 'PENDING' }, data: { status: 'CANCELED' },
    })
    if (!result.count) throw new BillingError('没有可取消的待付款人工订单', 409)
    return { ok: true }
  }, request)
}
