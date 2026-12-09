import { NextResponse, type NextRequest } from 'next/server'
import { checkAdminPermission } from '@/lib/adminAuth'
import { ItemReviewError } from '@/lib/services/batchItemReview'
import { planAdminChainCodes, type AdminChainPlanRow } from '@/lib/services/adminBatchEditService'

const MAX_ROWS = 50

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await checkAdminPermission()
  if (!auth.authorized) return auth.response ?? NextResponse.json({ error: '权限不足' }, { status: 403 })

  const { id } = await params
  const body = await request.json().catch(() => null)
  const rows: unknown = body?.rows
  const valid = Array.isArray(rows) && rows.length >= 2 && rows.length <= MAX_ROWS && rows.every(row =>
    row && Number.isInteger(row.id) && row.id > 0 && typeof row.word === 'string' && row.word.trim() &&
    row.word.length <= 100 && typeof row.code === 'string' && /^[a-z]{1,20}$/i.test(row.code.trim()))
  if (!valid || new Set(rows.map(row => row.id)).size !== rows.length) {
    return NextResponse.json({ error: '编码链无效' }, { status: 400 })
  }

  try {
    const plan = rows.map(({ id, word, code }: AdminChainPlanRow) => ({ id, word: word.trim(), code: code.trim().toLowerCase() }))
    return NextResponse.json({ codes: await planAdminChainCodes(id, plan) })
  } catch (error) {
    if (error instanceof ItemReviewError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error('Admin chain code plan failed:', error)
    return NextResponse.json({ error: '计算编码失败' }, { status: 500 })
  }
}
