import { prisma } from '@/lib/prisma'
import { adminRootBilling, adminUserId, billingAuditLog } from '@/lib/services/adminBilling'
import { BillingError } from '@/lib/services/billingProviders'

export function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRootBilling(async adminId => {
    const id = adminUserId((await params).id)
    const result = await prisma.redemptionCode.updateMany({
      where: { id, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() },
    })
    if (!result.count) throw new BillingError('兑换码不存在、已使用或已作废', 409)
    billingAuditLog('codes.revoke', { adminId, codeId: id })
    return { ok: true }
  }, request)
}
