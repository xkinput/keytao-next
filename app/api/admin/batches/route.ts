import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { checkAdminPermission } from '@/lib/adminAuth'
import type { Prisma } from '@prisma/client'
import { getAdminBatchStatus, PUBLISHED_BATCH_WHERE } from '@/lib/batchPublished'

function batchFilter(status: string): Prisma.BatchWhereInput {
  switch (status) {
    case 'Published':
      return PUBLISHED_BATCH_WHERE
    case 'Reviewed':
      return { OR: [
        { status: 'Rejected' },
        { status: 'Approved', OR: [
          { syncTask: null },
          { syncTask: { status: { not: PUBLISHED_BATCH_WHERE.syncTask.status } } },
        ] },
      ] }
    case 'Draft':
    case 'Approved':
    case 'Rejected':
      return { status }
    default:
      return { status: 'Submitted' }
  }
}

function positiveInteger(value: string | null, fallback: number) {
  const number = Number(value)
  return value && /^\d+$/.test(value) && Number.isSafeInteger(number) && number > 0 ? number : fallback
}

async function batchNavigation(id: string, where: Prisma.BatchWhereInput, ascending: boolean) {
  const anchor = await prisma.batch.findUnique({
    where: { id },
    select: { createAt: true, status: true, syncTask: { select: { status: true } } },
  })
  if (!anchor) return NextResponse.json({ error: '批次不存在' }, { status: 404 })

  const relative = (before: boolean): Prisma.BatchWhereInput => {
    const comparison = before === ascending ? 'lt' : 'gt'
    return { AND: [where, { OR: [
      { createAt: { [comparison]: anchor.createAt } },
      { createAt: anchor.createAt, id: { [comparison]: id } },
    ] }] }
  }
  const direction = ascending ? 'asc' : 'desc'
  const reverse = ascending ? 'desc' : 'asc'
  const [previous, next, before, total] = await Promise.all([
    prisma.batch.findFirst({ where: relative(true), select: { id: true }, orderBy: [{ createAt: reverse }, { id: reverse }] }),
    prisma.batch.findFirst({ where: relative(false), select: { id: true }, orderBy: [{ createAt: direction }, { id: direction }] }),
    prisma.batch.count({ where: relative(true) }),
    prisma.batch.count({ where }),
  ])
  return NextResponse.json({
    prevId: previous?.id ?? null,
    nextId: next?.id ?? null,
    position: before + 1,
    total,
    reviewStatus: getAdminBatchStatus(anchor),
  })
}

// GET /api/admin/batches - Get batches for admin review
export async function GET(request: NextRequest) {
  try {
    const authCheck = await checkAdminPermission()
    if (!authCheck.authorized) {
      return authCheck.response
    }

    const searchParams = request.nextUrl.searchParams
    const where = batchFilter(searchParams.get('status') ?? '')
    const ascending = where.status === 'Submitted' || where.status === 'Draft'
    const anchorId = searchParams.get('anchorId')
    if (anchorId) return await batchNavigation(anchorId, where, ascending)

    const pageSize = Math.min(50, positiveInteger(searchParams.get('pageSize'), 20))
    const total = await prisma.batch.count({ where })
    const totalPages = Math.ceil(total / pageSize)
    const page = Math.min(positiveInteger(searchParams.get('page'), 1), Math.max(1, totalPages))
    const direction = ascending ? 'asc' : 'desc'

    const batches = await prisma.batch.findMany({
      where,
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        creator: {
          select: {
            id: true,
            name: true,
            nickname: true
          }
        },
        syncTask: { select: { status: true } },
      },
      orderBy: [{ createAt: direction }, { id: direction }]
    })

    const counts = batches.length ? await prisma.pullRequest.groupBy({
      by: ['batchId', 'status'],
      where: { batchId: { in: batches.map(batch => batch.id) } },
      _count: { _all: true },
    }) : []
    const countsByBatch = new Map(batches.map(batch => [batch.id, { Approved: 0, Rejected: 0, Pending: 0 }]))
    for (const { batchId, status, _count } of counts) {
      const batchCounts = batchId === null ? undefined : countsByBatch.get(batchId)
      if (batchCounts) batchCounts[status] = _count._all
    }

    return NextResponse.json({
      batches: batches.map(({ syncTask, ...batch }) => {
        const { Approved: approvedCount, Rejected: rejectedCount, Pending: pendingCount } = countsByBatch.get(batch.id)!
        const totalCount = approvedCount + rejectedCount + pendingCount
        return {
          ...batch,
          reviewStatus: getAdminBatchStatus({ ...batch, syncTask }),
          approvedCount, rejectedCount, pendingCount, totalCount,
          _count: { pullRequests: totalCount },
        }
      }),
      pagination: { page, pageSize, total, totalPages },
    })
  } catch (error) {
    console.error('Get admin batches error:', error)
    return NextResponse.json({ error: '获取批次列表失败' }, { status: 500 })
  }
}
