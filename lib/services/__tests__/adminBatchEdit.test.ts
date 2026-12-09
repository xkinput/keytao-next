import { describe, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { createTestBatch, createTestUser, seedPhrases } from '@/lib/test/helpers'
import { saveAdminBatchEdits, type AdminItemEdit } from '../adminBatchEditService'
import { checkBatchConflictsWithWeight } from '../batchConflictService'
import { BatchContentLockedError } from '../batchContentGuard'
import { buildDependencies } from '../batchDependencyService'

vi.mock('@/lib/services/batchDependencyService', async importOriginal => {
  const actual = await importOriginal<typeof import('../batchDependencyService')>()
  return { ...actual, buildDependencies: vi.fn(actual.buildDependencies) }
})
const { SERIES } = vi.hoisted(() => ({
  SERIES: { 会员费: ['hyf', 'hyfi', 'hyfio'], 会议费: ['hyf', 'hyfa', 'hyfao'] } as Record<string, string[]>,
}))
// Offline encoder: words without a series fail to encode and keep only their stored code.
vi.mock('@/lib/services/keytaoEncoder', async importOriginal => ({
  ...await importOriginal<typeof import('../keytaoEncoder')>(),
  encodePhrase: vi.fn(async (word: string) => {
    if (!SERIES[word]) throw new Error(`no test series for ${word}`)
    return { codes: SERIES[word], flyKeyVariants: [] }
  }),
}))
vi.mock('@/lib/services/batchConflictService', async importOriginal => {
  const actual = await importOriginal<typeof import('../batchConflictService')>()
  return { ...actual, checkBatchConflictsWithWeight: vi.fn(actual.checkBatchConflictsWithWeight) }
})

async function submittedFixture(extra: { word: string; code: string }[] = []) {
  const author = await createTestUser()
  const { batch, prs: [fee, member, ...others] } = await createTestBatch(author.id, [
    { action: 'Create', word: '会员费', code: 'hyfio', type: 'Phrase' },
    { action: 'Create', word: '会议费', code: 'hyf', type: 'Phrase' },
    ...extra.map(row => ({ action: 'Create' as const, type: 'Phrase' as const, ...row })),
  ])
  await prisma.batch.update({ where: { id: batch.id }, data: { status: 'Submitted', contentVersion: 3, itemReviewStarted: true } })
  await prisma.pullRequest.update({ where: { id: member.id }, data: { status: 'Approved' } })
  return { batchId: batch.id, authorId: author.id, fee, member, others }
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
      edits: [editOf(fee, 'hyf'), editOf(member, 'hyfa')], chains: [[fee.id, member.id]],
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

  describe('re-checks every moved code on the server', () => {
    const save = (batchId: string, edits: AdminItemEdit[], chains: number[][] = []) =>
      saveAdminBatchEdits({ batchId, editorName: '审核员甲', expectedContentVersion: 3, edits, chains })
    const refused = (message: string) => ({ status: 400, message: expect.stringContaining(message) })

    it('refuses two new words on one code', async () => {
      const { batchId, fee, member } = await submittedFixture()
      const before = await snapshot(batchId)

      await expect(save(batchId, [editOf(member, 'hyf'), editOf(fee, 'hyf')])).rejects.toMatchObject(refused('重复'))

      expect(await snapshot(batchId)).toEqual(before)
    })

    it('refuses a code a live phrase holds', async () => {
      const { batchId, authorId, fee } = await submittedFixture()
      await seedPhrases(authorId, [{ word: '惠益费', code: 'hyfi' }])
      const before = await snapshot(batchId)

      await expect(save(batchId, [editOf(fee, 'hyfi')])).rejects.toMatchObject(refused('线上'))

      expect(await snapshot(batchId)).toEqual(before)
    })

    it('refuses dragged codes that are not what the server plans for that order', async () => {
      const { batchId, fee, member } = await submittedFixture()
      const before = await snapshot(batchId)

      // A stale or forged page: 会议费 is put on a code outside its own series.
      await expect(save(batchId, [editOf(fee, 'hyf'), editOf(member, 'zzz')], [[fee.id, member.id]]))
        .rejects.toMatchObject(refused('重新计算'))

      expect(await snapshot(batchId)).toEqual(before)
    })

    it('refuses a dragged row left without a free code until the admin types one', async () => {
      const { batchId, fee, member, others: [dues] } = await submittedFixture([{ word: '会费', code: 'hyf' }])
      const chains = [[fee.id, member.id, dues.id]]
      const before = await snapshot(batchId)

      // 会费 only has hyf, which 会员费 now takes first.
      await expect(save(batchId, [editOf(fee, 'hyf'), editOf(member, 'hyfa')], chains))
        .rejects.toMatchObject(refused('无可用编码'))
      expect(await snapshot(batchId)).toEqual(before)

      await save(batchId, [editOf(fee, 'hyf'), editOf(member, 'hyfa'), { ...editOf(dues, 'hyfe'), manualCode: true }], chains)
      expect((await snapshot(batchId)).rows.map(row => row.code)).toEqual(['hyf', 'hyfa', 'hyfe'])
    })

    it('reads live occupancy inside the save transaction', async () => {
      const { batchId, authorId, fee } = await submittedFixture()
      const actual = await vi.importActual<typeof import('../batchConflictService')>('../batchConflictService')
      // Another batch goes live on hyfi after the pre-checks ran.
      vi.mocked(checkBatchConflictsWithWeight).mockImplementationOnce(async items => {
        await seedPhrases(authorId, [{ word: '惠益费', code: 'hyfi' }])
        return actual.checkBatchConflictsWithWeight(items)
      })

      await expect(save(batchId, [editOf(fee, 'hyfi')])).rejects.toMatchObject(refused('线上'))
      expect((await snapshot(batchId)).batch.contentVersion).toBe(3)
    })
  })
})
