import { adminBilling, adminRootBilling, generateCodes, listCodes } from '@/lib/services/adminBilling'
import { billingBody } from '@/lib/services/billingHttp'

export function GET() {
  return adminBilling(async () => ({ codes: await listCodes() }))
}

export function POST(request: Request) {
  return adminRootBilling(async adminId => generateCodes(adminId, await billingBody(request)), request)
}
