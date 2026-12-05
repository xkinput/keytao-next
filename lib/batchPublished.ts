import type { Prisma, PullRequestStatus } from '@prisma/client'

// A batch counts as published once the GitHub sync task that carried it completed.
export const PUBLISHED_BATCH_WHERE = {
  status: 'Approved',
  syncTask: { status: 'Completed' }
} satisfies Prisma.BatchWhereInput

export function getAdminBatchStatus(batch: {
  status: string
  syncTask?: { status: string } | null
}) {
  if (batch.status === PUBLISHED_BATCH_WHERE.status &&
    batch.syncTask?.status === PUBLISHED_BATCH_WHERE.syncTask.status) return 'Published'
  if (batch.status === 'Draft' || batch.status === 'Submitted') return batch.status
  return 'Reviewed'
}

export const REVIEWED_BATCH_WHERE = {
  OR: [
    { status: 'Rejected' },
    { status: 'Approved', OR: [
      { syncTask: null },
      { syncTask: { status: { not: PUBLISHED_BATCH_WHERE.syncTask.status } } },
    ] },
  ],
} satisfies Prisma.BatchWhereInput

export function summarizeBatchStatuses(counts: Record<string, number>) {
  return {
    Draft: counts.Draft ?? 0,
    Submitted: counts.Submitted ?? 0,
    Reviewed: (counts.Approved ?? 0) + (counts.Rejected ?? 0) - (counts.Published ?? 0),
    Published: counts.Published ?? 0,
  }
}

type ItemStatusCounts = Record<PullRequestStatus, number>

export function emptyBatchItemCounts(): ItemStatusCounts {
  return { Approved: 0, Rejected: 0, Pending: 0 }
}

export function batchItemCounts({ Approved, Rejected, Pending }: ItemStatusCounts) {
  return { approvedCount: Approved, rejectedCount: Rejected, pendingCount: Pending, totalCount: Approved + Rejected + Pending }
}

export function countBatchItems(items: readonly { status: PullRequestStatus }[]) {
  const counts = emptyBatchItemCounts()
  for (const item of items) counts[item.status]++
  return batchItemCounts(counts)
}
