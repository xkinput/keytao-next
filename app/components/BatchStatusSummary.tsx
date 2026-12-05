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
  const hasPending = pendingCount !== undefined && pendingCount > 0
  const countsLabel = `通过 ${approvedCount} / 拒绝 ${rejectedCount}${hasPending ? ` / 待审核 ${pendingCount}` : ''}`
  return (
    <span className="inline-flex flex-wrap items-center gap-1 text-small">
      <Chip color={color} size="sm" variant="flat" title={status === 'Published' ? '已同步到 GitHub' : undefined}>
        {label}
      </Chip>
      {status !== 'Draft' && approvedCount !== undefined && rejectedCount !== undefined && (
        <Chip color="default" size="sm" variant="flat" role="img" title={countsLabel} aria-label={countsLabel}>
          <span className="inline-flex items-center gap-1 tabular-nums">
            <span className="text-success">{approvedCount}</span>
            <span className="text-default-500">/</span>
            <span className="text-danger">{rejectedCount}</span>
            {hasPending ? (
              <>
                <span className="text-default-500">/</span>
                <span className="text-default-500">{pendingCount}</span>
              </>
            ) : null}
          </span>
        </Chip>
      )}
    </span>
  )
}
