import { adminBilling, adminOverview } from '@/lib/services/adminBilling'

export function GET() {
  return adminBilling(() => adminOverview())
}
