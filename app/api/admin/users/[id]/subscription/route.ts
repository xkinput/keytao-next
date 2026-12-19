import { adminRootBilling, adminUserId, updateAdminSubscription } from '@/lib/services/adminBilling'
import { billingBody } from '@/lib/services/billingHttp'

export function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRootBilling(
    async adminId => updateAdminSubscription(adminUserId((await params).id), await billingBody(request), adminId),
    request,
  )
}
