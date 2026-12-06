import { NextRequest, NextResponse } from 'next/server'
import { requireVerifiedBotUser } from '@/lib/botUserAuth'
import { prisma } from '@/lib/prisma'
import { batchPreviewInclude, buildBatchPreview } from '@/lib/services/batchPreview'

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const query = request.nextUrl.searchParams
  try {
    const auth = await requireVerifiedBotUser(query.get('platform'), query.get('platformId'), { request, rawBody: '' })
    if (!auth.authorized) {
      return NextResponse.json({ success: false, message: auth.message }, { status: auth.status })
    }

    const { id } = await params
    const batch = await prisma.batch.findUnique({ where: { id }, include: batchPreviewInclude })
    if (!batch || ((batch.status === 'Draft' || batch.status === 'Rejected') && batch.creatorId !== auth.user.id)) {
      return NextResponse.json({ error: '批次不存在' }, { status: 404 })
    }
    return NextResponse.json(await buildBatchPreview(batch), { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[Bot API] Preview batch error:', error)
    return NextResponse.json({ error: '预览失败' }, { status: 500 })
  }
}
