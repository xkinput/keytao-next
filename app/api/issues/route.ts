import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { consumeRateLimit } from '@/lib/sharedRateLimit'
import { Prisma } from '@prisma/client'

const MAX_TITLE_LENGTH = 120
const MAX_CONTENT_LENGTH = 5000

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams
    const rawPage = parseInt(searchParams.get('page') || '1', 10)
    const rawPageSize = parseInt(searchParams.get('pageSize') || '10', 10)
    const page = Number.isFinite(rawPage) ? Math.min(100, Math.max(1, rawPage)) : 1
    const pageSize = Number.isFinite(rawPageSize) ? Math.min(100, Math.max(1, rawPageSize)) : 10
    const statusParam = searchParams.get('status')

    const where: Prisma.IssueWhereInput = {}
    if (statusParam === 'true' || statusParam === 'false') {
      where.status = statusParam === 'true'
    }

    const [issues, total] = await Promise.all([
      prisma.issue.findMany({
        where,
        include: {
          author: {
            select: {
              id: true,
              name: true,
              nickname: true
            }
          },
          comments: {
            select: {
              id: true
            }
          }
        },
        orderBy: { createAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize
      }),
      prisma.issue.count({ where })
    ])

    // Transform to add comment count
    const issuesWithCount = issues.map(issue => ({
      ...issue,
      _count: {
        comments: issue.comments.length
      },
      comments: undefined // Remove comments from response
    }))

    return NextResponse.json({
      issues: issuesWithCount,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.ceil(total / pageSize)
      }
    })
  } catch (error) {
    console.error('Get issues error:', error)
    return NextResponse.json(
      { error: '获取 issues 失败' },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await getSession()

    if (!session) {
      return NextResponse.json(
        { error: '未登录' },
        { status: 401 }
      )
    }

    const rateLimit = await consumeRateLimit(`issue:${session.id}`, { limit: 10, windowMs: 10 * 60_000 })
      .catch(() => null)
    if (!rateLimit) return NextResponse.json({ error: '创建 issue 失败' }, { status: 503 })
    if (!rateLimit.allowed) {
      return NextResponse.json({ error: '请求过于频繁' }, {
        status: 429,
        headers: { 'Retry-After': String(Math.ceil(rateLimit.retryAfterMs / 1000)) },
      })
    }

    const body = await request.json()
    const { title, content } = body
    const normalizedTitle = typeof title === 'string' ? title.trim() : ''
    const normalizedContent = typeof content === 'string' ? content.trim() : ''

    if (!normalizedTitle || !normalizedContent) {
      return NextResponse.json(
        { error: '标题和内容不能为空' },
        { status: 400 }
      )
    }

    if (normalizedTitle.length > MAX_TITLE_LENGTH || normalizedContent.length > MAX_CONTENT_LENGTH) {
      return NextResponse.json(
        { error: '标题或内容过长' },
        { status: 400 }
      )
    }

    const issue = await prisma.issue.create({
      data: {
        title: normalizedTitle,
        content: normalizedContent,
        status: true, // true = 开放, false = 已关闭
        authorId: session.id
      },
      include: {
        author: {
          select: {
            id: true,
            name: true,
            nickname: true
          }
        }
      }
    })

    return NextResponse.json({ issue })
  } catch (error) {
    console.error('Create issue error:', error)
    return NextResponse.json(
      { error: '创建 issue 失败' },
      { status: 500 }
    )
  }
}
