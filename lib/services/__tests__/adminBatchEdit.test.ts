import { describe, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { createTestBatch, createTestUser } from '@/lib/test/helpers'
import { saveAdminBatchEdits, type AdminItemEdit } from '../adminBatchEditService'
import { checkBatchConflictsWithWeight } from '../batchConflictService'
import { BatchContentLockedError } from '../batchContentGuard'
import { buildDependencies } from '../batchDependencyService'

vi.mock('@/lib/services/batchDependencyService', async importOriginal => {
  const actual = await importOriginal<typeof import('../batchDependencyService')>()
  return { ...actual, buildDependencies: vi.fn(actual.buildDependencies) }
})
vi.mock('@/lib/services/batchConflictService', async importOriginal => {
  const actual = await importOriginal<typeof import('../batchConflictService')>()
  return { ...actual, checkBatchConflictsWithWeight: vi.fn(actual.checkBatchConflictsWithWeight) }
})

async function submittedFixture() {
  const author = await createTestUser()
  const { batch, prs: [fee, member] } = await createTestBatch(author.id, [
    { action: 'Create', word: '会员费', code: 'hyfio', type: 'Phrase' },
    { action: 'Create', word: '会议费', code: 'hyf', type: 'Phrase' },
  ])
  await prisma.batch.update({ where: { id: batch.id }, data: { status: 'Submitted', contentVersion: 3, itemReviewStarted: true } })
  await prisma.pullRequest.update({ where: { id: member.id }, data: { status: 'Approved' } })
  return { batchId: batch.id, fee, member }
}

const editOf = (row: { id: number; word: string | null; code: string | null }, code: string): AdminItemEdit =>
  ({ id: row.id, word: row.word!, oldWord: null, code, type: 'Phrase' })

async function snapshot(batchId: string) {
  return {
    batch: await prisma.batch.findUniqueOrThrow({
      where: { id: batchId }, select: { contentVersion: true, description: true, status: true },
    }),
    rows: await prisma.pullRequest.findMany({
      where: { batchId }, orderBy: { id: 'asc' }, select: { id: true, code: true, status: true, weight: true },
    }),
    notes: await prisma.pullRequestReviewNote.count({ where: { pullRequest: { batchId } } }),
  }
}

describe('saveAdminBatchEdits', () => {
  it('swaps chain codes in one version bump, keeps review decisions and appends the admin log', async () => {
    const { batchId, fee, member } = await submittedFixture()

    const saved = await saveAdminBatchEdits({
      batchId, editorName: '审核员甲', expectedContentVersion: 3, now: new Date('2026-12-09T16:30:00Z'),
      edits: [editOf(fee, 'hyf'), editOf(member, 'hyfa')],
    })

    expect(saved.contentVersion).toBe(4)
    expect(await snapshot(batchId)).toEqual({
      batch: {
        contentVersion: 4, status: 'Submitted',
        description: 'Test batch\n管理员 审核员甲 2026-12-10 00:30 调整：会员费 hyfio→hyf；会议费 hyf→hyfa',
      },
      rows: [
        { id: fee.id, code: 'hyf', status: 'Pending', weight: null },
        { id: member.id, code: 'hyfa', status: 'Approved', weight: null },
      ],
      notes: 0,
    })
  })

  it('refuses a stale content version without writing anything', async () => {
    const { batchId, fee } = await submittedFixture()
    const before = await snapshot(batchId)

    await expect(saveAdminBatchEdits({
      batchId, editorName: '审核员甲', expectedContentVersion: 2, edits: [editOf(fee, 'hyf')],
    })).rejects.toBeInstanceOf(BatchContentLockedError)

    expect(await snapshot(batchId)).toEqual(before)
  })

  it('refuses when another writer bumps the version during the conflict checks', async () => {
    const { batchId, fee } = await submittedFixture()
    const before = await snapshot(batchId)
    const actual = await vi.importActual<typeof import('../batchConflictService')>('../batchConflictService')
    vi.mocked(checkBatchConflictsWithWeight).mockImplementationOnce(async items => {
      await prisma.batch.update({ where: { id: batchId }, data: { contentVersion: { increment: 1 } } })
      return actual.checkBatchConflictsWithWeight(items)
    })

    await expect(saveAdminBatchEdits({
      batchId, editorName: '审核员甲', expectedContentVersion: 3, edits: [editOf(fee, 'hyf')],
    })).rejects.toBeInstanceOf(BatchContentLockedError)

    expect(await snapshot(batchId)).toEqual({ ...before, batch: { ...before.batch, contentVersion: 4 } })
  })

  it('rolls the rows, description and version back when the transaction fails part-way', async () => {
    const { batchId, fee, member } = await submittedFixture()
    const before = await snapshot(batchId)
    // Fails after the description and both rows were written inside the transaction.
    vi.mocked(buildDependencies).mockRejectedValueOnce(new Error('dependency rebuild failed'))

    await expect(saveAdminBatchEdits({
      batchId, editorName: '审核员甲', expectedContentVersion: 3,
      edits: [editOf(fee, 'hyf'), editOf(member, 'hyfa')],
    })).rejects.toThrow('dependency rebuild failed')

    expect(buildDependencies).toHaveBeenCalled()
    expect(await snapshot(batchId)).toEqual(before)
  })
})
