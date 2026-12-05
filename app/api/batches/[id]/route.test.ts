import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  checkIsAdmin: vi.fn(),
  prisma: {
    batch: {
      findUnique: vi.fn(),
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
