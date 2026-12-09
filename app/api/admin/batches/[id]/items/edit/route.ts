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
// The name goes into a one-line batch log; a line break in it could forge more entries.
const logName = (value: string | null | undefined) => value?.replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]+/g, ' ').trim()

function parseChains(raw: unknown): number[][] | null {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || !raw.every(order => Array.isArray(order) && order.length > 0 && order.every(isId))) return null
  const ids = raw.flat()
  return ids.length <= MAX_ITEMS && new Set(ids).size === ids.length ? raw : null
}

function parseEdit(raw: unknown): AdminItemEdit | null {
  if (!raw || typeof raw !== 'object') return null
  const { id, word, oldWord, code, type, weight, remark, manualCode } = raw as Record<string, unknown>
  if (!isId(id) || typeof word !== 'string' || typeof code !== 'string' || !optionalString(oldWord) ||
    (manualCode !== undefined && typeof manualCode !== 'boolean') ||
    (type !== null && (typeof type !== 'string' || !isValidPhraseType(type))) ||
    (weight !== undefined && weight !== null && (!Number.isInteger(weight) || Math.abs(weight as number) > MAX_INT)) ||
    (remark !== undefined && !optionalString(remark))) return null
  return {
    id, word: word.trim(), code: code.trim(), oldWord: typeof oldWord === 'string' ? oldWord.trim() || null : null,
    type, ...(weight === undefined ? {} : { weight: weight as number | null }),
    ...(remark === undefined ? {} : { remark: remark as string | null }),
    ...(manualCode ? { manualCode: true } : {}),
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
  const chains = parseChains(body?.chains)
  if (!Number.isInteger(version) || version < 0 || version >= MAX_INT || !edits.length || edits.some(edit => !edit) || !chains ||
    new Set(edits.map(edit => edit!.id)).size !== edits.length) {
    return NextResponse.json({ error: '请提供有效的修改和批次版本' }, { status: 400 })
  }

  try {
    return NextResponse.json(await saveAdminBatchEdits({
      batchId: id, editorName: logName(auth.user?.nickname) || logName(auth.user?.name) || `#${auth.session.id}`,
      expectedContentVersion: version, edits: edits as AdminItemEdit[], chains,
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
