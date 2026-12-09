import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { creatorText } from '@/lib/batchDescription'
import { PUBLISHED_BATCH_WHERE, REVIEWED_BATCH_WHERE } from '@/lib/batchPublished'
import { batchSyncStatusSelect, summarizeBatches, visibleBatchWhere } from '@/lib/batchReviewSummary'
import { batchOrder, getBatchNeighbors } from '@/lib/batchNavigation'
import { DRAFT_TODO_STATUSES } from '@/lib/myDraftTodos'
import { BatchStatus, Prisma } from '@prisma/client'

// GET /api/batches - List batches
export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams
    const status = searchParams.get('status')
    const rawPage = parseInt(searchParams.get('page') || '1', 10)
    const rawPageSize = parseInt(searchParams.get('pageSize') || '10', 10)
    const page = Number.isFinite(rawPage) ? Math.min(100, Math.max(1, rawPage)) : 1
    const pageSize = Number.isFinite(rawPageSize) ? Math.min(100, Math.max(1, rawPageSize)) : 10
    const draftTodos = status === 'DraftTodos'
    const onlyMine = draftTodos || searchParams.get('onlyMine') === 'true'
    const search = searchParams.get('search')?.trim() || ''

    const session = await getSession()

    const where: Prisma.BatchWhereInput = {}
    if (draftTodos) {
      where.status = { in: DRAFT_TODO_STATUSES }
    } else if (status === 'Published') {
      Object.assign(where, PUBLISHED_BATCH_WHERE)
    } else if (status === 'Reviewed') {
      Object.assign(where, REVIEWED_BATCH_WHERE)
    } else if (status && Object.values(BatchStatus).includes(status as BatchStatus)) {
      where.status = status as BatchStatus
    }
    if (onlyMine && !session) {
      return NextResponse.json({ error: '未登录' }, { status: 401 })
    }
    if (onlyMine && session) {
      where.creatorId = session.id
    } else {
      where.AND = [visibleBatchWhere(session?.id)]
    }
    if (search.length > 50) {
      return NextResponse.json({ error: '搜索参数过长' }, { status: 400 })
    }
    if (search) {
      where.pullRequests = {
        some: {
          OR: [
            { word: { contains: search, mode: 'insensitive' } },
            { code: { contains: search, mode: 'insensitive' } }
          ]
        }
      }
    } else if (!onlyMine) {
      // Filter out batches with no pull requests in public list (when not searching)
      where.pullRequests = { some: {} }
    }

    const privateResponse = session ? { headers: { 'Cache-Control': 'private, no-store' } } : undefined
    const anchorId = searchParams.get('anchorId')
    if (anchorId) {
      const anchor = await prisma.batch.findFirst({
        where: { ...where, id: anchorId },
        select: { createAt: true },
      })
      if (!anchor) return NextResponse.json({ error: '批次不存在' }, { status: 404 })
      return NextResponse.json(await getBatchNeighbors(anchorId, anchor.createAt, where, false), privateResponse)
    }

    const [batches, total, latestSyncTask] = await Promise.all([
      prisma.batch.findMany({
        where,
        omit: { rejectionRead: !onlyMine },
        include: {
          syncTask: batchSyncStatusSelect,
          creator: {
            select: {
              id: true,
              name: true,
              nickname: true
            }
          },
          sourceIssue: {
            select: {
              id: true,
              title: true
            }
          },
          pullRequests: {
            take: 3,
            orderBy: { createAt: 'asc' },
            select: {
              id: true,
              status: true,
              hasConflict: true,
              action: true,
              code: true,
              word: true,
              oldWord: true
            }
          },
          _count: {
            select: {
              pullRequests: true
            }
          }
        },
        orderBy: batchOrder(false),
        skip: (page - 1) * pageSize,
        take: pageSize
      }),
      prisma.batch.count({ where }),
      prisma.syncTask.findFirst({
        where: { status: 'Completed', completedAt: { not: null } },
        orderBy: { completedAt: 'desc' },
        take: 1,
        select: { completedAt: true }
      })
    ])

    return NextResponse.json({
      batches: await summarizeBatches(batches),
      lastSyncedAt: latestSyncTask?.completedAt?.toISOString() ?? null,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.ceil(total / pageSize)
      }
    }, privateResponse)
  } catch (error) {
    console.error('Get batches error:', error)
    return NextResponse.json({ error: '获取批次失败' }, { status: 500 })
  }
}

// POST /api/batches - Create a batch
export async function POST(request: NextRequest) {
  try {
    const session = await getSession()
    if (!session) {
      return NextResponse.json({ error: '未登录' }, { status: 401 })
    }

    const body = await request.json()
    const { description, issueId } = body
    const normalizedDescription = typeof description === 'string' ? creatorText(description) : ''

    if (normalizedDescription.length > 200) {
      return NextResponse.json({ error: '批次描述过长' }, { status: 400 })
    }

    if (issueId !== undefined && (!Number.isInteger(issueId) || issueId <= 0)) {
      return NextResponse.json({ error: 'Issue ID 无效' }, { status: 400 })
    }

    const batch = await prisma.batch.create({
      data: {
        description: normalizedDescription || undefined,
        creatorId: session.id,
        issueId: issueId || undefined,
        status: 'Draft'
      },
      include: {
        creator: {
          select: {
            id: true,
            name: true,
            nickname: true
          }
        }
      }
    })

    return NextResponse.json({ batch })
  } catch (error) {
    console.error('Create batch error:', error)
    return NextResponse.json({ error: '创建批次失败' }, { status: 500 })
  }
}
