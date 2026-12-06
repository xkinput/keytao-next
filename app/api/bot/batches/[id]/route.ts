import { NextRequest, NextResponse } from 'next/server'
import { requireVerifiedBotUser } from '@/lib/botUserAuth'
import { prisma } from '@/lib/prisma'

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const query = request.nextUrl.searchParams
  try {
    const auth = await requireVerifiedBotUser(query.get('platform'), query.get('platformId'), { request, rawBody: '' })
    if (!auth.authorized) {
      return NextResponse.json({ success: false, message: auth.message }, { status: auth.status })
    }

    const { id } = await params
    const batch = await prisma.batch.findUnique({
      where: { id },
      select: {
        id: true,
        contentVersion: true,
        status: true,
        creatorId: true,
        pullRequests: {
          orderBy: { createAt: 'asc' },
          select: {
            id: true, userId: true, word: true, oldWord: true, code: true,
            action: true, type: true, weight: true, remark: true,
          },
        },
      },
    })
    if (!batch || ((batch.status === 'Draft' || batch.status === 'Rejected') && batch.creatorId !== auth.user.id)) {
      return NextResponse.json({ error: '批次不存在' }, { status: 404 })
    }
    return NextResponse.json({ batch }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[Bot API] Read batch error:', error)
    return NextResponse.json({ error: '获取批次失败' }, { status: 500 })
  }
}
