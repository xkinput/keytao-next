import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { codeMoveFixture } from '@/lib/test/batchCodeMoveFixture'

const mockRequireVerifiedBotUser = vi.fn()
const mockFindUnique = vi.fn()
const mockUpdateMany = vi.fn()
const mockCheckBatchConflicts = vi.fn()
const mockBuildWarnings = vi.fn()
const mockPhraseFindMany = vi.fn()
const mockExecuteRaw = vi.fn()
const mockLockedPullRequests = vi.fn()
const mockApproveItems = vi.fn()
const mockTransaction = vi.fn(async (callback: (tx: unknown) => unknown) => callback({
  batch: { updateMany: mockUpdateMany },
  pullRequest: { findMany: mockLockedPullRequests, updateMany: mockApproveItems },
  pullRequestReviewNote: { createMany: vi.fn() },
  phrase: { findMany: mockPhraseFindMany },
  $executeRawUnsafe: mockExecuteRaw,
}))

vi.mock('@/lib/botUserAuth', () => ({ requireVerifiedBotUser: mockRequireVerifiedBotUser }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    batch: { findUnique: mockFindUnique, updateMany: mockUpdateMany },
    phrase: { findMany: mockPhraseFindMany },
    $transaction: mockTransaction,
  },
}))
vi.mock('@/lib/services/batchConflictService', () => ({
  checkBatchConflictsWithWeight: mockCheckBatchConflicts,
}))
vi.mock('@/lib/services/batchSubmitWarnings', () => ({ buildBatchSubmitWarnings: mockBuildWarnings }))
vi.mock('@/lib/services/batchSkippedCodeWarnings', () => ({
  buildSkippedCandidateSlotWarnings: vi.fn(async () => []),
  collectSkippedCandidateSlotDependencies: vi.fn(async () => []),
}))
vi.mock('@/lib/services/batchPriorityOrderWarnings', () => ({ buildPriorityOrderWarnings: vi.fn(async () => []) }))

function request(body: unknown) {
  return new NextRequest('http://localhost/api/bot/batches/batch-1/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function draftBatch() {
  return {
    id: 'batch-1',
    creatorId: 42,
    status: 'Draft',
    contentVersion: 7,
    pullRequests: [{
      id: 1,
      action: 'Create',
      status: 'Pending',
      word: '测试',
      oldWord: null,
      code: 'ces',
      type: 'Phrase',
      weight: null,
      remark: null as string | null,
    }],
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockRequireVerifiedBotUser.mockResolvedValue({ authorized: true, user: { id: 42 } })
  mockFindUnique.mockResolvedValue(draftBatch())
  mockLockedPullRequests.mockResolvedValue(draftBatch().pullRequests)
  mockCheckBatchConflicts.mockResolvedValue([{ conflict: { hasConflict: false } }])
  mockBuildWarnings.mockReturnValue([])
  mockUpdateMany.mockResolvedValue({ count: 1 })
  mockPhraseFindMany.mockResolvedValue([])
  mockExecuteRaw.mockResolvedValue(0)
})

describe('bot batch submit content snapshot', () => {
  afterEach(() => vi.unstubAllEnvs())

  it.each([false, true])('checks a flagged move after taking the batch lock (review revoked: %s)', async revoked => {
    vi.stubEnv('BOT_IDENTITY_SECRET', 'test-secret')
    const { source, destination, replacement, target } = codeMoveFixture()
    const rows = [source, replacement, destination].map(row => ({ ...row, status: 'Pending' }))
    mockFindUnique.mockResolvedValue({ ...draftBatch(), pullRequests: rows })
    mockPhraseFindMany.mockResolvedValue([target])
    mockLockedPullRequests.mockResolvedValueOnce(rows).mockResolvedValueOnce(
      revoked ? rows.map(row => row === rows[2] ? { ...row, remark: null } : row) : rows,
    )
    mockApproveItems.mockResolvedValue({ count: 3 })
    const { POST } = await import('./[id]/submit/route')
    const context = { params: Promise.resolve({ id: 'batch-1' }) }
    const body = { platform: 'qq', platformId: 'u-1', expectedContentVersion: 7, approvedItemIds: [5133, 5134, 5135] }
    const preview = await POST(request({ ...body, previewOnly: true }), context)
    const { warningDigest, snapshotDigest } = await preview.json()
    const response = await POST(request({
      ...body, confirmed: true, expectedWarningDigest: warningDigest, expectedSnapshotDigest: snapshotDigest,
    }), context)

    expect(response.status).toBe(revoked ? 409 : 200)
    if (revoked) {
      expect(mockApproveItems).not.toHaveBeenCalled()
      return
    }
    expect(mockApproveItems).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        OR: [{ needsManualReview: false }, { id: { in: [5134, 5135] } }],
      }),
    }))
  })
  it('requires a non-negative integer expectedContentVersion on every request', async () => {
    const { POST } = await import('./[id]/submit/route')
    const res = await POST(request({ platform: 'qq', platformId: 'u-1' }), {
      params: Promise.resolve({ id: 'batch-1' }),
    })

    expect(res.status).toBe(400)
    expect(mockFindUnique).not.toHaveBeenCalled()
  })

  it('returns the exact batch id and content version with server warnings', async () => {
    mockBuildWarnings.mockReturnValue([{ type: 'duplicate_code', message: 'warning' }])
    const { POST } = await import('./[id]/submit/route')
    const res = await POST(request({
      platform: 'qq',
      platformId: 'u-1',
      expectedContentVersion: 7,
    }), { params: Promise.resolve({ id: 'batch-1' }) })

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({
      requiresConfirmation: true,
      batchId: 'batch-1',
      contentVersion: 7,
    })
    expect(mockUpdateMany).not.toHaveBeenCalled()
  })

  it.each([
    { id: 2 },
    { id: 1, needsManualReview: true },
    { id: 1, action: 'Delete' },
    { id: 1, appliedAt: new Date() },
  ])('refuses decisions for ineligible entries (%j)', async overrides => {
    const batch = draftBatch()
    batch.pullRequests[0] = { ...batch.pullRequests[0], ...overrides }
    mockFindUnique.mockResolvedValue(batch)
    const { POST } = await import('./[id]/submit/route')
    const res = await POST(request({
      platform: 'qq', platformId: 'u-1', expectedContentVersion: 7, approvedItemIds: [1],
    }), { params: Promise.resolve({ id: 'batch-1' }) })

    expect(res.status).toBe(409)
    expect(mockCheckBatchConflicts).not.toHaveBeenCalled()
    expect(mockUpdateMany).not.toHaveBeenCalled()
  })

  it('uses owner, status, and version in the final CAS and rejects stale snapshots', async () => {
    const { POST } = await import('./[id]/submit/route')
    const preview = await POST(request({
      platform: 'qq', platformId: 'u-1', expectedContentVersion: 7, previewOnly: true,
    }), { params: Promise.resolve({ id: 'batch-1' }) })
    const previewData = await preview.json()
    const warningDigest = previewData.warningDigest
    const snapshotDigest = previewData.snapshotDigest
    mockUpdateMany.mockResolvedValue({ count: 0 })
    const res = await POST(request({
      platform: 'qq',
      platformId: 'u-1',
      expectedContentVersion: 7,
      expectedWarningDigest: warningDigest,
      expectedSnapshotDigest: snapshotDigest,
      confirmed: true,
    }), { params: Promise.resolve({ id: 'batch-1' }) })

    expect(res.status).toBe(409)
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'batch-1',
        creatorId: 42,
        status: { in: ['Draft', 'Rejected'] },
        contentVersion: 7,
        itemReviewStarted: false,
      },
      data: { status: 'Submitted', reviewNote: null, contentVersion: { increment: 1 } },
    })
  })

  it('returns the advanced version after the status transition', async () => {
    const { POST } = await import('./[id]/submit/route')
    const preview = await POST(request({
      platform: 'qq', platformId: 'u-1', expectedContentVersion: 7, previewOnly: true,
    }), { params: Promise.resolve({ id: 'batch-1' }) })
    const previewData = await preview.json()

    const res = await POST(request({
      platform: 'qq',
      platformId: 'u-1',
      expectedContentVersion: 7,
      expectedWarningDigest: previewData.warningDigest,
      expectedSnapshotDigest: previewData.snapshotDigest,
      confirmed: true,
    }), { params: Promise.resolve({ id: 'batch-1' }) })

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      success: true,
      batch: { id: 'batch-1', status: 'Submitted', contentVersion: 8 },
    })
  })

  it.each([
    ['作者备注', 200],
    ['修改后的备注', 409],
  ])('rechecks only the author portion of a remark on confirmation (%j)', async (userRemark, status) => {
    const { POST } = await import('./[id]/submit/route')
    const batch = draftBatch()
    batch.pullRequests[0].remark = '作者备注'
    mockFindUnique.mockResolvedValue(batch)
    const payload = { platform: 'qq', platformId: 'u-1', expectedContentVersion: 7 }
    const params = { params: Promise.resolve({ id: batch.id }) }
    const preview = await POST(request({ ...payload, previewOnly: true }), params)
    const { warningDigest, snapshotDigest } = await preview.json()

    batch.pullRequests[0].remark = `${userRemark}\n\n--- miao-review:start ---\n本喵复审：通过\n--- miao-review:end ---`
    mockLockedPullRequests.mockResolvedValue(batch.pullRequests)
    const response = await POST(request({
      ...payload, confirmed: true, expectedWarningDigest: warningDigest, expectedSnapshotDigest: snapshotDigest,
    }), params)

    expect(response.status).toBe(status)
    expect(mockUpdateMany).toHaveBeenCalledTimes(status === 200 ? 1 : 0)
  })
})
