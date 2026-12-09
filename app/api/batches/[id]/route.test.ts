import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  checkIsAdmin: vi.fn(),
  prisma: {
    batch: {
      findUnique: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}))

vi.mock('@/lib/auth', () => ({ getSession: mocks.getSession }))
vi.mock('@/lib/adminAuth', () => ({ checkIsAdmin: mocks.checkIsAdmin }))
vi.mock('@/lib/prisma', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/services/batchAiReviewService', () => ({ buildBatchAiReviewItems: vi.fn().mockResolvedValue([]) }))
vi.mock('@/lib/services/batchConflictService', () => ({ checkBatchConflictsWithWeight: vi.fn().mockResolvedValue([]) }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getSession.mockResolvedValue({ id: 1 })
  mocks.checkIsAdmin.mockResolvedValue(false)
  mocks.prisma.batch.findUnique.mockResolvedValue({
    id: 'batch-1',
    creatorId: 1,
    status: 'Draft',
    contentVersion: 9,
  })
  mocks.prisma.batch.update.mockResolvedValue({ id: 'batch-1' })
  mocks.prisma.batch.deleteMany.mockResolvedValue({ count: 1 })
})

describe('GET /api/batches/[id]', () => {
  const request = new NextRequest('http://localhost/api/batches/batch-1')
  const context = { params: Promise.resolve({ id: 'batch-1' }) }

  it('counts both applied and unapplied items and exposes the completed sync state', async () => {
    mocks.getSession.mockResolvedValue(null)
    mocks.prisma.batch.findUnique.mockResolvedValue({
      id: 'batch-1',
      creatorId: 1,
      status: 'Approved',
      syncTask: { status: 'Completed' },
      pullRequests: ['Approved', 'Rejected', 'Pending'].map((status, id) => ({
        id, status, appliedAt: status === 'Approved' ? new Date('2026-01-01') : null,
        dependencies: [], dependedBy: [],
      })),
    })
    const { GET } = await import('./route')
    const response = await GET(request, context)
    expect(response.status).toBe(200)
    const { batch } = await response.json()
    expect(batch).toMatchObject({ reviewStatus: 'Published', approvedCount: 1, rejectedCount: 1, pendingCount: 1 })
    expect(batch).not.toHaveProperty('syncTask')
  })

  it('returns drafts only to their owner', async () => {
    mocks.prisma.batch.findUnique.mockResolvedValue({ id: 'batch-1', creatorId: 1, status: 'Draft', pullRequests: [] })
    const { GET } = await import('./route')
    const owned = await GET(request, context)
    expect(owned.headers.get('Cache-Control')).toBe('private, no-store')
    expect((await owned.json()).batch).toMatchObject({ reviewStatus: 'Draft', totalCount: 0 })
    mocks.getSession.mockResolvedValue({ id: 2 })
    expect((await GET(request, context)).status).toBe(404)
    mocks.getSession.mockResolvedValue(null)
    expect((await GET(request, context)).status).toBe(404)
  })
})

describe('DELETE /api/batches/[id]', () => {
  it('deletes only the exact editable owner snapshot', async () => {
    const { DELETE } = await import('./route')
    const response = await DELETE(new NextRequest('http://localhost'), {
      params: Promise.resolve({ id: 'batch-1' }),
    })

    expect(response.status).toBe(200)
    expect(mocks.prisma.batch.deleteMany).toHaveBeenCalledWith({
      where: {
        id: 'batch-1',
        creatorId: 1,
        status: { in: ['Draft', 'Rejected'] },
        contentVersion: 9,
        itemReviewStarted: false,
      },
    })
  })

  it('does not delete a batch that was submitted concurrently', async () => {
    mocks.prisma.batch.deleteMany.mockResolvedValue({ count: 0 })
    const { DELETE } = await import('./route')
    const response = await DELETE(new NextRequest('http://localhost'), {
      params: Promise.resolve({ id: 'batch-1' }),
    })

    expect(response.status).toBe(409)
  })
})

describe('PATCH /api/batches/[id]', () => {
  const log = '管理员 审核员甲 2026-12-10 00:30 调整：会员费 hyfio→hyf'
  const rename = async (description: string) => {
    const { PATCH } = await import('./route')
    return PATCH(
      new NextRequest('http://localhost/api/batches/batch-1', { method: 'PATCH', body: JSON.stringify({ description }) }),
      { params: Promise.resolve({ id: 'batch-1' }) },
    )
  }
  const saved = () => mocks.prisma.batch.update.mock.lastCall?.[0].data.description

  beforeEach(() => {
    mocks.prisma.batch.findUnique.mockResolvedValue({ id: 'batch-1', creatorId: 1, status: 'Submitted', description: `旧名字\n${log}` })
  })

  it('replaces only the creator text and keeps the adjustment log at the end', async () => {
    expect((await rename('  新名字  ')).status).toBe(200)
    expect(mocks.prisma.batch.update).toHaveBeenCalledWith({
      where: { id: 'batch-1', description: `旧名字\n${log}` },
      data: { description: `新名字\n${log}` },
    })
  })

  it('counts only the creator text against the 200-character limit', async () => {
    expect((await rename('名'.repeat(200))).status).toBe(200)
    expect(saved()).toBe(`${'名'.repeat(200)}\n${log}`)
    // A form still holding the whole description saves without doubling the log.
    expect((await rename(`${'名'.repeat(190)}\n${log}`)).status).toBe(200)
    expect(saved()).toBe(`${'名'.repeat(190)}\n${log}`)
    expect((await rename('名'.repeat(201))).status).toBe(400)
  })

  it('drops adjustment-shaped lines the creator typed, so only the review save can write them', async () => {
    const fake = '管理员 Admin 2026-01-01 00:00 调整：fake'
    for (const typed of [`a\n${fake}\n`, `a\r\n${fake}\r\n`, `a\n${fake}\nb`]) {
      expect((await rename(typed)).status).toBe(200)
      expect(saved()).toBe(`${typed.endsWith('b') ? 'a\nb' : 'a'}\n${log}`)
    }
    expect((await rename(fake)).status).toBe(400)
  })

  it('keeps a log that is followed by a blank line or CRLF', async () => {
    for (const stored of [`旧名字\n${log}\n`, `旧名字\r\n${log}\r\n`]) {
      mocks.prisma.batch.findUnique.mockResolvedValue({ id: 'batch-1', creatorId: 1, status: 'Submitted', description: stored })
      expect((await rename('新名字')).status).toBe(200)
      expect(saved()).toBe(`新名字\n${log}`)
    }
  })

  it('refuses to overwrite a log appended after the read', async () => {
    mocks.prisma.batch.update.mockRejectedValue(Object.assign(new Error('Record not found'), { code: 'P2025' }))
    expect((await rename('新名字')).status).toBe(409)
  })
})
