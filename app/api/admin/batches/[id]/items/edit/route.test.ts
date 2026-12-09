import { NextRequest, NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { checkAdminPermission } from '@/lib/adminAuth'
import { BatchContentLockedError } from '@/lib/services/batchContentGuard'
import { POST } from './route'

const { saveAdminBatchEdits } = vi.hoisted(() => ({ saveAdminBatchEdits: vi.fn() }))

vi.mock('@/lib/adminAuth', () => ({ checkAdminPermission: vi.fn() }))
vi.mock('@/lib/services/adminBatchEditService', () => ({
  saveAdminBatchEdits,
  AdminBatchEditConflictError: class extends Error {},
}))

const edit = { id: 12, word: '会员费', oldWord: null, code: 'hyf', type: 'Phrase', weight: null }

function save(body: Record<string, unknown>) {
  return POST(new NextRequest('http://localhost/api/admin/batches/batch-id/items/edit', {
    method: 'POST',
    body: JSON.stringify({ expectedContentVersion: 4, items: [edit], ...body }),
  }), { params: Promise.resolve({ id: 'batch-id' }) })
}

describe('admin batch edit route', () => {
  beforeEach(() => {
    saveAdminBatchEdits.mockReset().mockResolvedValue({ contentVersion: 5, items: [] })
    vi.mocked(checkAdminPermission).mockResolvedValue({
      authorized: true, session: { id: 7 }, user: { name: 'root', nickname: '审核员甲' },
    } as never)
  })

  it.each([401, 403])('rejects a caller the admin check refuses with %i before touching the batch', async status => {
    vi.mocked(checkAdminPermission).mockResolvedValue({
      authorized: false, response: NextResponse.json({ error: 'no' }, { status }),
    } as never)

    const response = await save({})

    expect(response.status).toBe(status)
    expect(saveAdminBatchEdits).not.toHaveBeenCalled()
  })

  it('names the admin as the editor', async () => {
    const response = await save({})

    expect(response.status).toBe(200)
    expect(saveAdminBatchEdits).toHaveBeenCalledWith({
      batchId: 'batch-id', editorName: '审核员甲', expectedContentVersion: 4, edits: [edit], chains: [],
    })
  })

  it('keeps line breaks and control characters in the admin name out of the batch log', async () => {
    vi.mocked(checkAdminPermission).mockResolvedValue({
      authorized: true, session: { id: 7 }, user: { name: 'root', nickname: '甲\n管理员 乙\u2028伪造' },
    } as never)
    await save({})
    expect(saveAdminBatchEdits).toHaveBeenLastCalledWith(expect.objectContaining({ editorName: '甲 管理员 乙 伪造' }))

    vi.mocked(checkAdminPermission).mockResolvedValue({
      authorized: true, session: { id: 7 }, user: { name: 'root', nickname: '\r\n' },
    } as never)
    await save({})
    expect(saveAdminBatchEdits).toHaveBeenLastCalledWith(expect.objectContaining({ editorName: 'root' }))
  })

  it('maps a stale content version to 409', async () => {
    saveAdminBatchEdits.mockRejectedValue(new BatchContentLockedError())

    const response = await save({})

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: '批次内容已被其他操作修改，请刷新后重试' })
  })

  it.each([
    { expectedContentVersion: undefined },
    { items: [] },
    { items: [edit, edit] },
    { items: [{ ...edit, type: 'Nope' }] },
    { items: [{ ...edit, weight: 1.5 }] },
    { items: [{ ...edit, manualCode: 'yes' }] },
    { chains: 'x' },
    { chains: [[12, 12]] },
    { chains: [[12], [12]] },
  ])('rejects malformed input %j', async body => {
    const response = await save(body)

    expect(response.status).toBe(400)
    expect(saveAdminBatchEdits).not.toHaveBeenCalled()
  })
})
