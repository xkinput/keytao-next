import { billingJson, billingResponse, billingUser } from '@/lib/services/billingHttp'
import { listUserOrders } from '@/lib/services/billingProviders'

export async function GET(request: Request) {
  return billingResponse(async () => {
    const userId = await billingUser(request)
    return billingJson({ orders: await listUserOrders(userId) })
  })
}
