import { adminBilling, adminUserId, adminUserUsage } from '@/lib/services/adminBilling'

export function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminBilling(async () => adminUserUsage(adminUserId((await params).id)))
}
