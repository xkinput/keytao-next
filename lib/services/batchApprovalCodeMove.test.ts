import { afterEach, describe, expect, it, vi } from 'vitest'
import { codeMoveFixture } from '@/lib/test/batchCodeMoveFixture'
import { prisma } from '@/lib/prisma'
import { approveSubmittedBatch, BatchNeedsManualReviewError } from './batchApprovalService'

vi.mock('@/lib/prisma', () => ({
  prisma: { batch: { findUnique: vi.fn() }, $transaction: vi.fn() },
}))
vi.mock('./batchConflictService', () => ({ checkBatchConflictsWithWeight: vi.fn().mockResolvedValue([]) }))
vi.mock('./botWarningSnapshot', async importOriginal => ({
  ...await importOriginal<typeof import('./botWarningSnapshot')>(),
  buildBotWarningDigest: vi.fn().mockResolvedValue('stable'),
  lockPhraseTableForWarningSnapshot: vi.fn(),
}))

describe('bot auto-approval move gate inside the transaction', () => {
  afterEach(() => vi.unstubAllEnvs())

  it.each(['valid', 'review revoked', 'source changed'])('rechecks the current rows and dictionary (%s)', async scenario => {
    vi.stubEnv('BOT_IDENTITY_SECRET', 'test-secret')
    const { source, destination, replacement, target } = codeMoveFixture()
    const rows = [source, replacement, destination].map(row => ({ ...row, status: 'Approved' }))
    const lockedRows = scenario === 'review revoked'
      ? rows.map(row => row.id === destination.id ? { ...row, remark: null } : row) : rows
    const reachedDeleteCheck = new Error('reached delete target verification')
    const findUnique = vi.fn().mockRejectedValue(reachedDeleteCheck)
    const tx = {
      batch: { updateMany: vi.fn().mockResolvedValue({ count: 1 }), findUniqueOrThrow: vi.fn().mockResolvedValue({ contentVersion: 8 }) },
      pullRequest: { findMany: vi.fn().mockResolvedValue(lockedRows) },
      phrase: {
        findMany: vi.fn().mockResolvedValue([scenario === 'source changed' ? { ...target, weight: 101 } : target]),
        findUnique,
      },
    }
    vi.mocked(prisma.batch.findUnique).mockResolvedValue({
      id: 'batch', status: 'Submitted', contentVersion: 7, pullRequests: rows,
    } as never)
    vi.mocked(prisma.$transaction).mockImplementation(callback => callback(tx as never))

    const result = approveSubmittedBatch({ batchId: 'batch', mode: 'bot-auto', allowDelete: false })
    if (scenario === 'valid') {
      await expect(result).rejects.toBe(reachedDeleteCheck)
      expect(findUnique).toHaveBeenCalledOnce()
    } else {
      await expect(result).rejects.toBeInstanceOf(BatchNeedsManualReviewError)
      expect(findUnique).not.toHaveBeenCalled()
    }
  })
})
