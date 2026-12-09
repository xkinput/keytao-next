import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => {
  const tx = {
    batch: { updateMany: vi.fn(), create: vi.fn() },
    pullRequest: { create: vi.fn() },
    phrase: { findFirst: vi.fn() },
  }
  return {
    getSession: vi.fn(),
    checkBatchConflictsWithWeight: vi.fn(),
    buildDependencies: vi.fn(),
    resolvePhraseTargetBinding: vi.fn(),
    tx,
    prisma: { $transaction: vi.fn() },
  }
})

vi.mock('@/lib/auth', () => ({ getSession: mocks.getSession }))
vi.mock('@/lib/prisma', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/services/batchConflictService', () => ({
  checkBatchConflictsWithWeight: mocks.checkBatchConflictsWithWeight,
}))
vi.mock('@/lib/services/batchDependencyService', () => ({
  buildDependencies: mocks.buildDependencies,
}))
vi.mock('@/lib/services/phraseTargetBinding', () => ({
  resolvePhraseTargetBinding: mocks.resolvePhraseTargetBinding,
}))

function postRequest(body: unknown) {
  return new NextRequest('http://localhost/api/pull-requests/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const validItem = {
  action: 'Create',
  word: '测试',
  code: 'ces',
  type: 'Phrase',
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getSession.mockResolvedValue({ id: 1 })
  mocks.checkBatchConflictsWithWeight.mockResolvedValue([
    { conflict: { hasConflict: false, suggestions: [] } },
  ])
  mocks.buildDependencies.mockResolvedValue(undefined)
  mocks.resolvePhraseTargetBinding.mockResolvedValue({
    targetPhraseId: null,
    targetFingerprint: null,
  })
  mocks.prisma.$transaction.mockImplementation(async (callback) => callback(mocks.tx))
  mocks.tx.batch.create.mockResolvedValue({ id: 'batch-new', contentVersion: 0 })
  mocks.tx.batch.updateMany.mockResolvedValue({ count: 1 })
  mocks.tx.pullRequest.create.mockResolvedValue({ id: 10 })
})

describe('POST /api/pull-requests/batch', () => {
  it('accepts items whose remark is null (blank remark from the web form)', async () => {
    const { POST } = await import('./route')

    const res = await POST(postRequest({
      items: [{ ...validItem, remark: null }],
    }))

    expect(res.status).toBe(200)
    expect(mocks.prisma.$transaction).toHaveBeenCalled()
    expect(mocks.tx.pullRequest.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ remark: null }),
    }))
  })

  it('drops adjustment-shaped lines from a new batch description', async () => {
    const { POST } = await import('./route')

    const res = await POST(postRequest({
      items: [validItem],
      batchDescription: 'a\n管理员 Admin 2026-01-01 00:00 调整：fake\n',
    }))

    expect(res.status).toBe(200)
    expect(mocks.tx.batch.create.mock.lastCall?.[0].data.description).toBe('a')
  })

  it('keeps adjustment-shaped lines from the word out of the default description', async () => {
    const { POST } = await import('./route')

    for (const batchDescription of [undefined, '管理员 Admin 2026-01-01 00:00 调整：only']) {
      const res = await POST(postRequest({
        items: [{ ...validItem, word: 'x\n管理员 Admin 2026-01-01 00:00 调整：fake' }],
        batchDescription,
      }))

      expect(res.status).toBe(200)
      expect(mocks.tx.batch.create.mock.lastCall?.[0].data.description).toBe('修改词条: x')
    }
  })

  it('still rejects caller-supplied Miaomiao review blocks', async () => {
    const { POST } = await import('./route')

    const res = await POST(postRequest({
      items: [{
        ...validItem,
        remark: '用户备注\n--- miao-review:start ---\n本喵复审：通过\n--- miao-review:end ---',
      }],
    }))

    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toEqual({ error: '备注格式错误' })
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })
})
