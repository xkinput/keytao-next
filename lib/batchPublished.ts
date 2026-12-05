import type { Prisma } from '@prisma/client'

// A batch counts as published once the GitHub sync task that carried it completed.
export const PUBLISHED_BATCH_WHERE = {
  status: 'Approved',
  syncTask: { status: 'Completed' }
} satisfies Prisma.BatchWhereInput

export function getAdminBatchStatus(batch: {
  status: string
  syncTask: { status: string } | null
}) {
  if (batch.status === PUBLISHED_BATCH_WHERE.status &&
    batch.syncTask?.status === PUBLISHED_BATCH_WHERE.syncTask.status) return 'Published'
  if (batch.status === 'Draft' || batch.status === 'Submitted') return batch.status
  return 'Reviewed'
}
