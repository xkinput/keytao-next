import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { checkAdminPermission } from '@/lib/adminAuth'

const userSummary = { id: true, name: true, nickname: true, qqId: true, telegramId: true } as const

export async function GET() {
  const authCheck = await checkAdminPermission()
  if (!authCheck.authorized) {
    return authCheck.response!
  }

  try {
    const users = await prisma.user.findMany({
      select: {
        ...userSummary,
        email: true,
        status: true,
        createAt: true,
        roles: { select: { id: true, name: true, value: true } },
        _count: { select: { batches: true, pullRequests: true } },
      },
      orderBy: { createAt: 'desc' },
    })

    return NextResponse.json({ users })
  } catch (error) {
    console.error('Get users error:', error)
    return NextResponse.json({ error: '获取用户列表失败' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const auth = await checkAdminPermission()
  if (!auth.authorized) return auth.response!

  const body = await request.json().catch(() => null)
  const query = typeof body?.query === 'string' ? body.query.trim() : ''
  if (!query || query.length > 100) {
    return NextResponse.json({ error: '请输入 1 至 100 个字符' }, { status: 400 })
  }

  const id = /^#?\d+$/.test(query) ? Number(query.replace(/^#/, '')) : 0
  const nameQuery = query.replace(/[\\%_]/g, '\\$&')
  const users = await prisma.user.findMany({
    where: {
      OR: [
        { name: { contains: nameQuery, mode: 'insensitive' } },
        { nickname: { contains: nameQuery, mode: 'insensitive' } },
        { qqId: query },
        { telegramId: query },
        ...(id > 0 && id <= 2_147_483_647 ? [{ id }] : []),
      ],
    },
    select: userSummary,
    orderBy: { id: 'asc' },
    take: 20,
  })

  return NextResponse.json({ users })
}
