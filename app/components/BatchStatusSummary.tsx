import { Chip } from '@/lib/heroui-compat'
import { getAdminBatchStatus } from '@/lib/batchPublished'
import { ADMIN_BATCH_STATUS, type BatchDisplayStatus } from '@/lib/constants/adminBatchStatus'

export interface BatchSummaryFields {
  reviewStatus?: BatchDisplayStatus
  approvedCount?: number
  rejectedCount?: number
  pendingCount?: number
}

export default function BatchStatusSummary({ batch }: { batch: BatchSummaryFields & { status?: string } }) {
  const status = batch.reviewStatus ?? getAdminBatchStatus({ status: batch.status ?? 'Submitted' })
  const { label, color } = ADMIN_BATCH_STATUS[status]
  const { approvedCount, rejectedCount, pendingCount } = batch
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 text-small">
      <Chip color={color} size="sm" variant="flat" title={status === 'Published' ? '已同步到 GitHub' : undefined}>
        {label}
      </Chip>
      {status === 'Published' && <span className="text-default-500">已同步到 GitHub</span>}
      {status !== 'Draft' && approvedCount !== undefined && rejectedCount !== undefined && (
        <>
          <span className="text-success">通过 {approvedCount}</span>
          <span className="text-danger">拒绝 {rejectedCount}</span>
          {!!pendingCount && <span className="text-default-500">待审核 {pendingCount}</span>}
        </>
      )}
    </span>
  )
}
