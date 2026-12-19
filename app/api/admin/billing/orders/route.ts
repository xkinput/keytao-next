import { prisma } from '@/lib/prisma'
import { adminBilling, orderSelect } from '@/lib/services/adminBilling'

export function GET() {
  return adminBilling(async () => ({
    orders: await prisma.paymentOrder.findMany({
      select: orderSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200,
    }),
  }))
}
