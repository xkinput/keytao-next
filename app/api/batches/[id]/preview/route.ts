import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { checkAdminPermission } from '@/lib/adminAuth'
import { prisma } from '@/lib/prisma'
import { batchPreviewInclude, buildBatchPreview } from '@/lib/services/batchPreview'

// GET /api/batches/:id/preview - Preview batch execution result
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await params
        const reviewing = request.nextUrl.searchParams.get('review') === '1'
        if (reviewing) {
            const auth = await checkAdminPermission()
            if (!auth.authorized) {
                return auth.response ?? NextResponse.json({ error: '权限不足' }, { status: 403 })
            }
        }

        const found = await prisma.batch.findUnique({
            where: { id },
            include: batchPreviewInclude
        })

        if (!found || (!reviewing && found.status === 'Draft' && found.creatorId !== (await getSession())?.id)) {
            return NextResponse.json({ error: '批次不存在' }, { status: 404 })
        }

        const privateResponse = found.status === 'Draft'
            ? { headers: { 'Cache-Control': 'private, no-store' } } : undefined
        return NextResponse.json(await buildBatchPreview(found, reviewing), privateResponse)
    } catch (error) {
        console.error('Preview batch error:', error)
        return NextResponse.json({ error: '预览失败' }, { status: 500 })
    }
}
