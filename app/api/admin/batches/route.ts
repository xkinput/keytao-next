import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { checkAdminPermission } from '@/lib/adminAuth'
import type { Prisma } from '@prisma/client'
import { getAdminBatchStatus, PUBLISHED_BATCH_WHERE, REVIEWED_BATCH_WHERE } from '@/lib/batchPublished'
import { batchSyncStatusSelect, summarizeBatches } from '@/lib/batchReviewSummary'
import { batchOrder, getBatchNeighbors } from '@/lib/batchNavigation'

function batchFilter(status: string): Prisma.BatchWhereInput {
  switch (status) {
    case 'Published':
      return PUBLISHED_BATCH_WHERE
    case 'Reviewed':
      return REVIEWED_BATCH_WHERE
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

  return NextResponse.json({
    ...await getBatchNeighbors(id, anchor.createAt, where, ascending),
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
        syncTask: batchSyncStatusSelect,
      },
      orderBy: batchOrder(ascending)
    })

    return NextResponse.json({
      batches: (await summarizeBatches(batches)).map(batch => ({
        ...batch,
        _count: { pullRequests: batch.totalCount },
      })),
      pagination: { page, pageSize, total, totalPages },
    })
  } catch (error) {
    console.error('Get admin batches error:', error)
    return NextResponse.json({ error: '获取批次列表失败' }, { status: 500 })
  }
}
