import { prisma } from '@/lib/prisma'
import { batchItemCounts, emptyBatchItemCounts, getAdminBatchStatus } from '@/lib/batchPublished'
import type { Prisma } from '@prisma/client'

export const batchSyncStatusSelect = { select: { status: true } } as const

export async function summarizeBatches<T extends { id: string; status: string; syncTask?: { status: string } | null }>(batches: T[]) {
  if (!batches.length) return []
  const groups = await prisma.pullRequest.groupBy({
    by: ['batchId', 'status'],
    where: { batchId: { in: batches.map(batch => batch.id) } },
    _count: { _all: true },
  })
  const counts = new Map(batches.map(batch => [batch.id, emptyBatchItemCounts()]))
  for (const { batchId, status, _count } of groups) {
    const batchCounts = batchId === null ? undefined : counts.get(batchId)
    if (batchCounts) batchCounts[status] = _count._all
  }
  return batches.map(({ syncTask, ...batch }) => ({
    ...batch,
    reviewStatus: getAdminBatchStatus({ status: batch.status, syncTask }),
    ...batchItemCounts(counts.get(batch.id) ?? emptyBatchItemCounts()),
  }))
}

export function visibleBatchWhere(userId?: number): Prisma.BatchWhereInput {
  return { OR: [{ status: { not: 'Draft' } }, ...(userId === undefined ? [] : [{ creatorId: userId }])] }
}
