import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getAdminBatchStatus, summarizeBatchStatuses } from '@/lib/batchPublished'
import { normalizePublicBatchFilter } from '@/lib/constants/adminBatchStatus'
import { GET, POST } from './route'
import { GET as getIssue } from '../issues/[id]/route'
import { GET as getUserStats } from '../user/stats/route'

const { getSession, batch, pullRequest, issue, syncTask } = vi.hoisted(() => ({
  getSession: vi.fn(),
  batch: { findMany: vi.fn(), count: vi.fn(), findFirst: vi.fn(), groupBy: vi.fn(), create: vi.fn() },
  pullRequest: { groupBy: vi.fn(), count: vi.fn() },
  issue: { findUnique: vi.fn() },
  syncTask: { findFirst: vi.fn() },
}))

vi.mock('@/lib/auth', () => ({ getSession }))
vi.mock('@/lib/prisma', () => ({ prisma: { batch, pullRequest, issue, syncTask } }))

const approved = { id: 'approved', status: 'Approved', syncTask: { status: 'Completed' } }
const submitted = { id: 'submitted', status: 'Submitted', syncTask: null }
const group = (batchId: string, status: string, count: number) => ({ batchId, status, _count: { _all: count } })
const get = (query = '') => GET(new NextRequest(`http://localhost/api/batches?${query}`))

beforeEach(() => {
  vi.resetAllMocks()
  getSession.mockResolvedValue(null)
  batch.findMany.mockResolvedValue([])
  batch.count.mockResolvedValue(0)
  batch.groupBy.mockResolvedValue([])
  pullRequest.groupBy.mockResolvedValue([])
  pullRequest.count.mockResolvedValue(0)
  syncTask.findFirst.mockResolvedValue(null)
})

describe('public batch list', () => {
  it('groups the current page once, including items outside the card preview', async () => {
    batch.findMany.mockResolvedValue([approved, submitted])
    pullRequest.groupBy.mockResolvedValue([
      group('approved', 'Approved', 8), group('approved', 'Rejected', 2), group('submitted', 'Pending', 5),
    ])
    const response = await get('page=3&pageSize=2')
    expect(response.status).toBe(200)
    expect((await response.json()).batches).toEqual([
      { id: 'approved', status: 'Approved', reviewStatus: 'Published', approvedCount: 8, rejectedCount: 2, pendingCount: 0, totalCount: 10 },
      { id: 'submitted', status: 'Submitted', reviewStatus: 'Submitted', approvedCount: 0, rejectedCount: 0, pendingCount: 5, totalCount: 5 },
    ])
    expect(batch.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 4, take: 2 }))
    expect(pullRequest.groupBy).toHaveBeenCalledExactlyOnceWith({
      by: ['batchId', 'status'],
      where: { batchId: { in: ['approved', 'submitted'] } },
      _count: { _all: true },
    })
  })

  it.each([
    ['Approved', { status: 'Approved' }],
    ['Rejected', { status: 'Rejected' }],
    ['Submitted', { status: 'Submitted' }],
    ['Published', { status: 'Approved', syncTask: { status: 'Completed' } }],
    ['Reviewed', { OR: [
      { status: 'Rejected' },
      { status: 'Approved', OR: [{ syncTask: null }, { syncTask: { status: { not: 'Completed' } } }] },
    ] }],
  ])('applies the API predicate for %s', async (status, predicate) => {
    expect((await get(`status=${status}`)).status).toBe(200)
    expect(batch.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining(predicate),
    }))
  })

  it('keeps drafts private and rejects unauthenticated onlyMine requests', async () => {
    expect((await get('onlyMine=true')).status).toBe(401)
    expect(batch.findMany).not.toHaveBeenCalled()
    await get('status=Draft')
    expect(batch.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { status: 'Draft', AND: [{ OR: [{ status: { not: 'Draft' } }] }], pullRequests: { some: {} } },
    }))
    getSession.mockResolvedValue({ id: 5 })
    expect((await get('status=Draft&onlyMine=true')).headers.get('Cache-Control')).toBe('private, no-store')
    expect(batch.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { status: 'Draft', creatorId: 5 } }))
  })

  it('queries both neighbors across page boundaries with the same search, status and owner', async () => {
    const createAt = new Date('2026-01-01')
    getSession.mockResolvedValue({ id: 5 })
    batch.findFirst.mockResolvedValueOnce({ createAt }).mockResolvedValueOnce({ id: 'newer' }).mockResolvedValueOnce({ id: 'older' })
    batch.count.mockResolvedValueOnce(100).mockResolvedValueOnce(250)
    const response = await get('anchorId=anchor&status=Submitted&onlyMine=true&search=test&pageSize=1')
    expect(await response.json()).toEqual({ prevId: 'newer', nextId: 'older', position: 101, total: 250 })
    const where = {
      creatorId: 5,
      status: 'Submitted',
      pullRequests: { some: { OR: [
        { word: { contains: 'test', mode: 'insensitive' } },
        { code: { contains: 'test', mode: 'insensitive' } },
      ] } },
    }
    expect(batch.findFirst).toHaveBeenNthCalledWith(1, { where: { ...where, id: 'anchor' }, select: { createAt: true } })
    expect(batch.findFirst).toHaveBeenNthCalledWith(3, {
      where: { AND: [where, { OR: [{ createAt: { lt: createAt } }, { createAt, id: { lt: 'anchor' } }] }] },
      select: { id: true },
      orderBy: [{ createAt: 'desc' }, { id: 'desc' }],
    })
    expect(batch.findMany).not.toHaveBeenCalled()
    expect(pullRequest.groupBy).not.toHaveBeenCalled()
  })

  it('does not navigate from an inaccessible draft anchor', async () => {
    batch.findFirst.mockResolvedValue(null)
    expect((await get('anchorId=private&status=all')).status).toBe(404)
    expect(batch.findFirst).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'private', AND: [{ OR: [{ status: { not: 'Draft' } }] }], pullRequests: { some: {} } },
      select: { createAt: true },
    })
    expect(batch.count).not.toHaveBeenCalled()
  })
})

describe('related batch summaries', () => {
  it('returns counts for the current user’s recent batches', async () => {
    getSession.mockResolvedValue({ id: 5 })
    batch.findMany.mockResolvedValue([approved])
    pullRequest.groupBy.mockResolvedValueOnce([]).mockResolvedValueOnce([group('approved', 'Approved', 3)])
    const response = await getUserStats()
    expect(response.status).toBe(200)
    expect((await response.json()).recentBatches).toMatchObject([{ reviewStatus: 'Published', approvedCount: 3 }])
    expect(batch.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { creatorId: 5 } }))
  })

  it('filters issue batch references before aggregating review counts', async () => {
    issue.findUnique.mockResolvedValue({ id: 1, batches: [submitted] })
    pullRequest.groupBy.mockResolvedValue([group('submitted', 'Pending', 2)])
    const response = await getIssue(new NextRequest('http://localhost/api/issues/1'), { params: Promise.resolve({ id: '1' }) })
    expect(response.status).toBe(200)
    expect((await response.json()).issue.batches).toMatchObject([{ reviewStatus: 'Submitted', pendingCount: 2 }])
    expect(issue.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      include: expect.objectContaining({
        batches: expect.objectContaining({ where: { OR: [{ status: { not: 'Draft' } }] } }),
      }),
    }))
  })
})

describe('batch display status', () => {
  it.each([
    ['Draft', null, 'Draft'], ['Submitted', null, 'Submitted'], ['Rejected', null, 'Reviewed'],
    ['Approved', null, 'Reviewed'], ['Approved', 'Failed', 'Reviewed'], ['Approved', 'Completed', 'Published'],
  ])('classifies %s with sync state %s', (status, sync, expected) => {
    expect(getAdminBatchStatus({ status, syncTask: sync ? { status: sync } : null })).toBe(expected)
  })

  it('normalizes cached tab values and counts each dashboard batch in one status', () => {
    expect(['all', 'Draft', 'Submitted', 'Approved', 'Rejected', 'Published'].map(normalizePublicBatchFilter))
      .toEqual(['all', 'Draft', 'Submitted', 'Reviewed', 'Reviewed', 'Published'])
    expect(summarizeBatchStatuses({ Draft: 1, Submitted: 2, Approved: 4, Rejected: 1, Published: 2 }))
      .toEqual({ Draft: 1, Submitted: 2, Reviewed: 3, Published: 2 })
  })
})

describe('POST /api/batches', () => {
  it('drops adjustment-shaped lines from the new description', async () => {
    getSession.mockResolvedValue({ id: 1 })
    batch.create.mockResolvedValue({ id: 'batch-new' })
    const response = await POST(new NextRequest('http://localhost/api/batches', {
      method: 'POST',
      body: JSON.stringify({ description: 'a\r\n管理员 Admin 2026-01-01 00:00 调整：fake\r\n' }),
    }))
    expect(response.status).toBe(200)
    expect(batch.create.mock.lastCall?.[0].data.description).toBe('a')
  })
})
