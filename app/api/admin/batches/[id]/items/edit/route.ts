import { NextResponse, type NextRequest } from 'next/server'
import { checkAdminPermission } from '@/lib/adminAuth'
import { isValidPhraseType } from '@/lib/constants/phraseTypes'
import { BatchContentLockedError } from '@/lib/services/batchContentGuard'
import { ItemReviewError } from '@/lib/services/batchItemReview'
import { AdminBatchEditConflictError, saveAdminBatchEdits, type AdminItemEdit } from '@/lib/services/adminBatchEditService'

const MAX_INT = 2147483647
const MAX_ITEMS = 500

const isId = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0 && (value as number) <= MAX_INT
const optionalString = (value: unknown) => value === null || typeof value === 'string'

function parseEdit(raw: unknown): AdminItemEdit | null {
  if (!raw || typeof raw !== 'object') return null
  const { id, word, oldWord, code, type, weight, remark } = raw as Record<string, unknown>
  if (!isId(id) || typeof word !== 'string' || typeof code !== 'string' || !optionalString(oldWord) ||
    (type !== null && (typeof type !== 'string' || !isValidPhraseType(type))) ||
    (weight !== undefined && weight !== null && (!Number.isInteger(weight) || Math.abs(weight as number) > MAX_INT)) ||
    (remark !== undefined && !optionalString(remark))) return null
  return {
    id, word: word.trim(), code: code.trim(), oldWord: typeof oldWord === 'string' ? oldWord.trim() || null : null,
    type, ...(weight === undefined ? {} : { weight: weight as number | null }),
    ...(remark === undefined ? {} : { remark: remark as string | null }),
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await checkAdminPermission()
  if (!auth.authorized) return auth.response ?? NextResponse.json({ error: '权限不足' }, { status: 403 })
  if (!auth.session) return NextResponse.json({ error: '未登录' }, { status: 401 })

  const { id } = await params
  const body = await request.json().catch(() => null)
  const version = body?.expectedContentVersion
  const rawItems = body?.items
  const edits = Array.isArray(rawItems) && rawItems.length > 0 && rawItems.length <= MAX_ITEMS ? rawItems.map(parseEdit) : []
  if (!Number.isInteger(version) || version < 0 || version >= MAX_INT || !edits.length || edits.some(edit => !edit) ||
    new Set(edits.map(edit => edit!.id)).size !== edits.length) {
    return NextResponse.json({ error: '请提供有效的修改和批次版本' }, { status: 400 })
  }

  try {
    return NextResponse.json(await saveAdminBatchEdits({
      batchId: id, editorName: auth.user?.nickname || auth.user?.name || `#${auth.session.id}`,
      expectedContentVersion: version, edits: edits as AdminItemEdit[],
    }))
  } catch (error) {
    if (error instanceof AdminBatchEditConflictError) {
      return NextResponse.json({ error: error.message, conflicts: error.conflicts }, { status: error.status })
    }
    if (error instanceof BatchContentLockedError || error instanceof ItemReviewError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    console.error('Admin batch edit failed:', error)
    return NextResponse.json({ error: '保存修改失败' }, { status: 500 })
  }
}
