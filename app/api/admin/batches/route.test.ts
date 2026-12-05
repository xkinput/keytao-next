import { NextRequest, NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeAdminBatchFilter } from '@/lib/constants/adminBatchStatus'
import { GET } from './route'

const { checkAdminPermission, batch, groupBy } = vi.hoisted(() => ({
  checkAdminPermission: vi.fn(),
  batch: { count: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn() },
  groupBy: vi.fn(),
}))

vi.mock('@/lib/adminAuth', () => ({ checkAdminPermission }))
vi.mock('@/lib/prisma', () => ({ prisma: { batch, pullRequest: { groupBy } } }))

async function get(query = '') {
  const response = await GET(new NextRequest(`http://localhost/api/admin/batches?${query}`))
  if (!response) throw new Error('Expected a response')
  return response
}

beforeEach(() => {
  vi.resetAllMocks()
  checkAdminPermission.mockResolvedValue({ authorized: true })
  batch.count.mockResolvedValue(103)
  batch.findMany.mockResolvedValue([])
  groupBy.mockResolvedValue([])
})

describe('GET /api/admin/batches', () => {
  it.each([
    ['', 1, 20, 6],
    ['page=3&pageSize=10', 3, 10, 11],
    ['page=-2&pageSize=2.5', 1, 20, 6],
    ['page=2e0&pageSize=0', 1, 20, 6],
    ['page=999&pageSize=900', 3, 50, 3],
  ])('bounds the page for query %s', async (query, page, pageSize, totalPages) => {
    expect(await (await get(query)).json()).toEqual({
      batches: [],
      pagination: { page, pageSize, total: 103, totalPages },
    })
    expect(batch.findMany).toHaveBeenCalledWith(expect.objectContaining({
      skip: (page - 1) * pageSize,
      take: pageSize,
    }))
    expect(groupBy).not.toHaveBeenCalled()
  })

  it('returns page one for an empty filter', async () => {
    batch.count.mockResolvedValue(0)
    expect((await (await get('page=2')).json()).pagination).toEqual({
      page: 1, pageSize: 20, total: 0, totalPages: 0,
    })
  })

  it.each([
    ['Submitted', { status: 'Submitted' }, 'asc'],
    ['unknown', { status: 'Submitted' }, 'asc'],
    ['Approved', { status: 'Approved' }, 'desc'],
    ['Rejected', { status: 'Rejected' }, 'desc'],
    ['Draft', { status: 'Draft' }, 'asc'],
    ['Published', { status: 'Approved', syncTask: { status: 'Completed' } }, 'desc'],
    ['Reviewed', { OR: [
      { status: 'Rejected' },
      { status: 'Approved', OR: [{ syncTask: null }, { syncTask: { status: { not: 'Completed' } } }] },
    ] }, 'desc'],
  ])('filters and sorts %s with a stable tie-breaker', async (status, where, direction) => {
    await get(`status=${status}`)
    expect(batch.count).toHaveBeenCalledWith({ where })
    expect(batch.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where, orderBy: [{ createAt: direction }, { id: direction }],
    }))
  })

  it('groups the current page and classifies completed GitHub syncs', async () => {
    batch.findMany.mockResolvedValue([
      { id: 'pending', status: 'Submitted', syncTask: null },
      { id: 'mixed', status: 'Approved', syncTask: null },
      { id: 'failed', status: 'Approved', syncTask: { status: 'Failed' } },
      { id: 'rejected', status: 'Rejected', syncTask: null },
      { id: 'synced', status: 'Approved', syncTask: { status: 'Completed' } },
    ])
    groupBy.mockResolvedValue([
      { batchId: 'pending', status: 'Pending', _count: { _all: 2 } },
      { batchId: 'pending', status: 'Approved', _count: { _all: 1 } },
      { batchId: 'mixed', status: 'Approved', _count: { _all: 3 } },
      { batchId: 'mixed', status: 'Rejected', _count: { _all: 2 } },
      { batchId: 'rejected', status: 'Rejected', _count: { _all: 1 } },
      { batchId: 'synced', status: 'Approved', _count: { _all: 4 } },
    ])

    const { batches } = await (await get()).json()
    expect(groupBy).toHaveBeenCalledExactlyOnceWith({
      by: ['batchId', 'status'],
      where: { batchId: { in: ['pending', 'mixed', 'failed', 'rejected', 'synced'] } },
      _count: { _all: true },
    })
    expect(batches).toMatchObject([
      { reviewStatus: 'Submitted', approvedCount: 1, rejectedCount: 0, pendingCount: 2, totalCount: 3 },
      { reviewStatus: 'Reviewed', approvedCount: 3, rejectedCount: 2, pendingCount: 0, totalCount: 5, _count: { pullRequests: 5 } },
      { reviewStatus: 'Reviewed', totalCount: 0 },
      { reviewStatus: 'Reviewed', rejectedCount: 1 },
      { reviewStatus: 'Published', approvedCount: 4 },
    ])
  })

  it('finds the next pending batch after an anchor that has already been approved', async () => {
    const createAt = new Date('2026-01-01')
    batch.findUnique.mockResolvedValue({ createAt, status: 'Approved', syncTask: null })
    batch.findFirst.mockResolvedValueOnce({ id: 'previous' }).mockResolvedValueOnce({ id: 'next' })
    batch.count.mockResolvedValueOnce(29).mockResolvedValueOnce(55)
    expect(await (await get('status=Submitted&anchorId=current')).json()).toEqual({
      prevId: 'previous', nextId: 'next', position: 30, total: 55, reviewStatus: 'Reviewed',
    })
    expect(batch.findFirst).toHaveBeenNthCalledWith(2, {
      where: { AND: [{ status: 'Submitted' }, { OR: [
        { createAt: { gt: createAt } }, { createAt, id: { gt: 'current' } },
      ] }] },
      select: { id: true },
      orderBy: [{ createAt: 'asc' }, { id: 'asc' }],
    })
    expect(batch.findMany).not.toHaveBeenCalled()
  })

  it('rejects non-admins before reading batches', async () => {
    checkAdminPermission.mockResolvedValue({
      authorized: false,
      response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    })
    expect((await get()).status).toBe(403)
    expect((await get('anchorId=current')).status).toBe(403)
    expect(batch.count).not.toHaveBeenCalled()
    expect(batch.findUnique).not.toHaveBeenCalled()
  })
})

describe('cached batch filters', () => {
  it.each([
    ['Approved', 'Reviewed'], ['Rejected', 'Reviewed'], ['Reviewed', 'Reviewed'],
    ['Published', 'Published'], ['Submitted', 'Submitted'], ['unknown', 'Submitted'],
  ])('maps %s to the visible %s filter', (cached, visible) => {
    expect(normalizeAdminBatchFilter(cached)).toBe(visible)
  })
})
