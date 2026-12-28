import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signToken } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { createTestUser } from '@/lib/test/helpers'
import { MARKET_ITEM_LIMIT, MARKET_UPLOAD_MAX_REQUEST_BYTES } from '@/lib/services/market'
import { resetPredictionGuardState } from '@/lib/services/aiPredictGuard'

const mockHeaders = vi.hoisted(() => ({
  current: new Headers(),
}))

vi.mock('next/headers', () => ({
  headers: async () => mockHeaders.current,
}))

import { GET as listItems, POST as postItem } from '@/app/api/market/items/route'
import {
  DELETE as deleteItem,
  GET as getItem,
  PATCH as patchItem,
} from '@/app/api/market/items/[id]/route'
import { GET as getContent } from '@/app/api/market/items/[id]/content/route'
import { POST as reportItem } from '@/app/api/market/items/[id]/report/route'
import { GET as listMine } from '@/app/api/market/mine/route'
import { GET as adminList } from '@/app/api/admin/market/route'
import { POST as adminModerate } from '@/app/api/admin/market/[id]/route'

function setAuth(token: string | null) {
  mockHeaders.current = new Headers()
  if (token) {
    mockHeaders.current.set('authorization', `Bearer ${token}`)
  }
}

function makeRequest(
  url: string,
  options: {
    method?: string
    body?: string
    token?: string | null
    headers?: Record<string, string>
  } = {},
): NextRequest {
  const token = options.token ?? null
  setAuth(token)
  const headers: Record<string, string> = { ...(options.headers ?? {}) }
  if (token) {
    headers.authorization = `Bearer ${token}`
  }
  if (options.body !== undefined && !headers['content-type']) {
    headers['content-type'] = 'application/json'
  }
  return new NextRequest(url, {
    method: options.method ?? 'GET',
    headers,
    body: options.body,
  })
}

function sampleTheme(tag: string) {
  return JSON.stringify({
    version: 3,
    meta: { id: `my.theme-${tag}`, name: `Local ${tag}` },
    light: { pc: { panel: { background: '#FFFFFF', backgroundImage: 'ink-mist' } } },
  })
}

function sampleKeyboard(tag: string) {
  return JSON.stringify({
    version: 2,
    meta: { id: `my.kb-${tag}`, name: `Local KB ${tag}` },
    rows: [[{ label: 'a', value: 'a', hint: tag }]],
  })
}

describe('Market API integration (DB-backed)', () => {
  let owner: { id: number; name: string | null; email: string | null }
  let ownerToken: string
  let other: { id: number; name: string | null; email: string | null }
  let otherToken: string
  let admin: { id: number; name: string | null; email: string | null }
  let adminToken: string

  beforeEach(async () => {
    owner = await createTestUser({
      name: 'secret_login_owner',
      email: 'test_market_owner@example.com',
    })
    await prisma.user.update({
      where: { id: owner.id },
      data: { nickname: '主题作者', phone: '13800138000' },
    })
    ownerToken = await signToken({ id: owner.id, name: owner.name!, tv: 0 })

    other = await createTestUser({
      name: 'secret_login_other',
      email: 'test_market_other@example.com',
    })
    await prisma.user.update({
      where: { id: other.id },
      data: { nickname: null, phone: '13900139000' },
    })
    otherToken = await signToken({ id: other.id, name: other.name!, tv: 0 })

    admin = await createTestUser({
      name: 'secret_login_admin',
      email: 'test_market_admin@example.com',
    })
    const role = await prisma.role.upsert({
      where: { value: 'R:MANAGER' },
      update: {},
      create: { name: '管理员', value: 'R:MANAGER' },
    })
    await prisma.user.update({
      where: { id: admin.id },
      data: { nickname: '管理员', roles: { connect: { id: role.id } } },
    })
    adminToken = await signToken({ id: admin.id, name: admin.name!, tv: 0 })
  })

  afterEach(() => {
    setAuth(null)
    resetPredictionGuardState()
  })

  it('requires login, enforces rate limit and streaming body limit, and publishes immediately', async () => {
    // 1. Login required.
    const unauth = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        body: JSON.stringify({ kind: 'theme', name: 'A', content: sampleTheme('1') }),
      }),
    )
    expect(unauth.status).toBe(401)
    expect((await unauth.json()).code).toBe('unauthorized')

    // 2. Streaming body limit (> 600 KB) rejected with 413 too_large even with forged Content-Length.
    const huge = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        headers: { 'content-length': '20' },
        body: JSON.stringify({
          kind: 'theme',
          name: 'Huge',
          content: 'a'.repeat(MARKET_UPLOAD_MAX_REQUEST_BYTES + 2048),
        }),
      }),
    )
    expect(huge.status).toBe(413)
    expect((await huge.json()).code).toBe('too_large')

    // 2b. Blocked word inside content -> 422 text_rejected, nothing inserted.
    const badWord = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'keyboard',
          name: '正常键盘',
          content: JSON.stringify({
            version: 2,
            meta: { id: 'my.bad' },
            rows: [[{ label: '傻逼', value: 'x' }]],
          }),
        }),
      }),
    )
    expect(badWord.status).toBe(422)
    expect((await badWord.json()).code).toBe('text_rejected')

    // 2c. Picture hidden as data:image text -> 400 invalid, nothing inserted.
    const hiddenPic = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '暗藏图片',
          content: JSON.stringify({
            version: 3,
            meta: { id: 'my.pic', note: 'data:image/png;base64,iVBORw0KGgo=' },
          }),
        }),
      }),
    )
    expect(hiddenPic.status).toBe(400)
    expect((await hiddenPic.json()).code).toBe('invalid')
    expect(await prisma.marketItem.count({ where: { userId: owner.id } })).toBe(0)

    // 3. Valid theme upload -> 201 PUBLISHED, content rewritten & ETag matches contentHash.
    const res = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '晴空主题',
          description: '干净耐看',
          content: sampleTheme('sky'),
        }),
      }),
    )
    expect(res.status).toBe(201)
    const { item } = await res.json()
    expect(item.status).toBe('PUBLISHED')
    expect(item.note).toBeNull()
    expect(item.kind).toBe('theme')
    expect(item.name).toBe('晴空主题')
    expect(item.description).toBe('干净耐看')
    expect(item.formatVersion).toBe(3)

    // Verify content endpoint headers & ETag + 304.
    const contentRes = await getContent(
      makeRequest(`http://localhost/api/market/items/${item.id}/content`),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(contentRes.status).toBe(200)
    expect(contentRes.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(contentRes.headers.get('x-content-type-options')).toBe('nosniff')
    expect(contentRes.headers.get('cache-control')).toBe('public, max-age=3600')
    expect(contentRes.headers.get('etag')).toBe(`"${item.contentHash}"`)
    const contentText = await contentRes.text()
    expect(createHash('sha256').update(contentText, 'utf8').digest('hex')).toBe(item.contentHash)
    const parsedContent = JSON.parse(contentText) as { meta: { name: string; description: string } }
    expect(parsedContent.meta.name).toBe('晴空主题')
    expect(parsedContent.meta.description).toBe('干净耐看')

    const notModified = await getContent(
      makeRequest(`http://localhost/api/market/items/${item.id}/content`, {
        headers: { 'if-none-match': `"${item.contentHash}"` },
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(notModified.status).toBe(304)

    // 4. Retry of identical upload -> 200 with existing item, no duplicate row.
    const retry = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '晴空主题',
          description: '干净耐看',
          content: sampleTheme('sky'),
        }),
      }),
    )
    expect(retry.status).toBe(200)
    const retryData = await retry.json()
    expect(retryData.item.id).toBe(item.id)
    expect(await prisma.marketItem.count({ where: { userId: owner.id } })).toBe(1)

    // 5. Rate limit: after 10 requests in an hour, 11th returns 429 + Retry-After.
    for (let i = 0; i < 5; i++) {
      await postItem(
        makeRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: JSON.stringify({
            kind: 'keyboard',
            name: `键盘 ${i}`,
            content: sampleKeyboard(`r-${i}`),
          }),
        }),
      )
    }
    // We've now consumed 1 (huge) + 1 (badWord) + 1 (hiddenPic) + 1 (sky) + 1 (retry) + 5 (keyboards) = 10 uploads.
    const rateLimited = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'keyboard',
          name: 'Over Rate',
          content: sampleKeyboard('over-rate'),
        }),
      }),
    )
    expect(rateLimited.status).toBe(429)
    expect((await rateLimited.json()).code).toBe('rate_limited')
    expect(Number(rateLimited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
  })

  it('prevents two concurrent uploads from exceeding the 30-item limit', async () => {
    // Seed 29 items directly for owner.
    const baseTime = new Date('2026-12-28T01:00:00.000Z')
    await prisma.marketItem.createMany({
      data: Array.from({ length: MARKET_ITEM_LIMIT - 1 }, (_, i) => {
        const content = sampleTheme(`seed-${i}`)
        return {
          id: `seed_item_${String(i).padStart(2, '0')}`,
          userId: owner.id,
          kind: 'theme' as const,
          name: `Seed ${i}`,
          description: '',
          formatVersion: 3,
          content,
          contentHash: createHash('sha256').update(content).digest('hex'),
          contentBytes: Buffer.byteLength(content, 'utf8'),
          status: 'PUBLISHED' as const,
          publishedAt: new Date(baseTime.getTime() + i * 1000),
        }
      }),
    })

    // Fire two distinct uploads at the exact same time.
    const [r1, r2] = await Promise.all([
      postItem(
        makeRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: JSON.stringify({
            kind: 'theme',
            name: 'Race A',
            content: sampleTheme('race-a'),
          }),
        }),
      ),
      postItem(
        makeRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: JSON.stringify({
            kind: 'theme',
            name: 'Race B',
            content: sampleTheme('race-b'),
          }),
        }),
      ),
    ])

    const statuses = [r1.status, r2.status].sort((a, b) => a - b)
    expect(statuses).toEqual([201, 409])
    const rejectedBody = r1.status === 409 ? await r1.json() : await r2.json()
    expect(rejectedBody.code).toBe('limit_reached')
    expect(await prisma.marketItem.count({ where: { userId: owner.id } })).toBe(MARKET_ITEM_LIMIT)

    // Retrying the 30th item that succeeded must still return 200 (not 409 limit_reached).
    const winnerTag = r1.status === 201 ? 'race-a' : 'race-b'
    const winnerName = r1.status === 201 ? 'Race A' : 'Race B'
    const retryAtLimit = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: winnerName,
          content: sampleTheme(winnerTag),
        }),
      }),
    )
    expect(retryAtLimit.status).toBe(200)
    expect(await prisma.marketItem.count({ where: { userId: owner.id } })).toBe(MARKET_ITEM_LIMIT)
  })

  it('hides private fields from public JSON and pages cleanly without gaps or doubles', async () => {
    // Upload by `other` (nickname is null -> must show "键友", never login name/email/phone/numeric id).
    const otherRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: otherToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '匿名昵称主题',
          content: sampleTheme('anon-nick'),
        }),
      }),
    )
    expect(otherRes.status).toBe(201)

    const listRes = await listItems(makeRequest('http://localhost/api/market/items?kind=theme'))
    expect(listRes.status).toBe(200)
    expect(listRes.headers.get('cache-control')).toBe('public, max-age=60')
    const rawListText = await listRes.text()
    expect(rawListText).not.toContain('secret_login_other')
    expect(rawListText).not.toContain('test_market_other@example.com')
    expect(rawListText).not.toContain('13900139000')
    expect(rawListText).not.toContain(`"id":${other.id}`)
    expect(rawListText).not.toContain('"userId"')
    expect(rawListText).not.toContain('"content":')

    const parsedList = JSON.parse(rawListText) as {
      items: Array<{ id: string; author: { id: string; name: string } }>
    }
    expect(parsedList.items[0].author.name).toBe('键友')
    expect(parsedList.items[0].author.id).not.toBe(String(other.id))

    // Cursor paging test with tied timestamps (same publishedAt for 3 items) + distinct timestamps.
    await prisma.marketItem.deleteMany()
    const tiedTime = new Date('2026-12-28T05:00:00.000Z')
    const seeded = [
      { id: 'item_g', publishedAt: new Date('2026-12-28T06:00:00.000Z') },
      { id: 'item_f', publishedAt: tiedTime },
      { id: 'item_e', publishedAt: tiedTime },
      { id: 'item_d', publishedAt: tiedTime },
      { id: 'item_c', publishedAt: new Date('2026-12-28T04:00:00.000Z') },
      { id: 'item_b', publishedAt: new Date('2026-12-28T03:00:00.000Z') },
      { id: 'item_a', publishedAt: new Date('2026-12-28T02:00:00.000Z') },
    ]
    await prisma.marketItem.createMany({
      data: seeded.map((entry, idx) => {
        const content = sampleTheme(`pg-${idx}`)
        return {
          id: entry.id,
          userId: owner.id,
          kind: 'theme' as const,
          name: `Page Item ${entry.id}`,
          description: '',
          formatVersion: 3,
          content,
          contentHash: createHash('sha256').update(content).digest('hex'),
          contentBytes: Buffer.byteLength(content, 'utf8'),
          status: 'PUBLISHED' as const,
          publishedAt: entry.publishedAt,
        }
      }),
    })

    const collected: string[] = []
    let cursor: string | null = null
    for (let page = 0; page < 10; page++) {
      const qs = cursor ? `?kind=theme&limit=2&cursor=${encodeURIComponent(cursor)}` : '?kind=theme&limit=2'
      const pageRes = await listItems(makeRequest(`http://localhost/api/market/items${qs}`))
      expect(pageRes.status).toBe(200)
      const body = (await pageRes.json()) as {
        items: Array<{ id: string }>
        nextCursor: string | null
      }
      collected.push(...body.items.map((x) => x.id))
      cursor = body.nextCursor
      if (!cursor) break
    }

    expect(collected).toEqual(['item_g', 'item_f', 'item_e', 'item_d', 'item_c', 'item_b', 'item_a'])
    expect(new Set(collected).size).toBe(7)

    // Query search & >64 char rejection.
    const searchRes = await listItems(
      makeRequest('http://localhost/api/market/items?kind=theme&q=item_e'),
    )
    expect(searchRes.status).toBe(200)
    const searchBody = (await searchRes.json()) as { items: Array<{ id: string }> }
    expect(searchBody.items.map((x) => x.id)).toEqual(['item_e'])

    const longSearch = await listItems(
      makeRequest(`http://localhost/api/market/items?q=${'a'.repeat(65)}`),
    )
    expect(longSearch.status).toBe(400)
    expect((await longSearch.json()).code).toBe('invalid')
  })

  it('enforces HIDDEN access rules, owner-only PATCH/DELETE, reporting, and admin moderation', async () => {
    // Owner uploads an item.
    const createRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '原始名称',
          description: '原始介绍',
          content: sampleTheme('mod'),
        }),
      }),
    )
    expect(createRes.status).toBe(201)
    const { item } = await createRes.json()

    // Non-owner cannot PATCH or DELETE published item -> 403 forbidden.
    const otherPatch = await patchItem(
      makeRequest(`http://localhost/api/market/items/${item.id}`, {
        method: 'PATCH',
        token: otherToken,
        body: JSON.stringify({ name: '盗改' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(otherPatch.status).toBe(403)
    expect((await otherPatch.json()).code).toBe('forbidden')

    const otherDelete = await deleteItem(
      makeRequest(`http://localhost/api/market/items/${item.id}`, {
        method: 'DELETE',
        token: otherToken,
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(otherDelete.status).toBe(403)
    expect((await otherDelete.json()).code).toBe('forbidden')

    // Anonymous user reports item (behind proxy with X-Real-IP) -> 204.
    const repRes = await reportItem(
      makeRequest(`http://localhost/api/market/items/${item.id}/report`, {
        method: 'POST',
        headers: { 'x-real-ip': '203.0.113.55' },
        body: JSON.stringify({ reason: 'spam', detail: '广告推广' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(repRes.status).toBe(204)

    // Non-admin cannot access admin market endpoint -> 403.
    const nonAdminList = await adminList(
      makeRequest('http://localhost/api/admin/market?filter=reported', { token: otherToken }),
    )
    expect(nonAdminList.status).toBe(403)

    // Admin sees item in reported list.
    const reportedRes = await adminList(
      makeRequest('http://localhost/api/admin/market?filter=reported', { token: adminToken }),
    )
    expect(reportedRes.status).toBe(200)
    const reportedBody = await reportedRes.json()
    expect(reportedBody.items).toHaveLength(1)
    expect(reportedBody.items[0].id).toBe(item.id)
    expect(reportedBody.items[0].reports).toHaveLength(1)

    // Hide without note -> 400.
    const hideNoNote = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: '   ' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(hideNoNote.status).toBe(400)

    // Admin hides item with note.
    const hideRes = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: '包含广告信息' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(hideRes.status).toBe(200)
    const hiddenItem = (await hideRes.json()).item
    expect(hiddenItem.status).toBe('HIDDEN')
    expect(hiddenItem.note).toBe('包含广告信息')

    // Public list excludes HIDDEN item.
    const publicList = await listItems(makeRequest('http://localhost/api/market/items'))
    expect((await publicList.json()).items).toHaveLength(0)

    // Anonymous and other users receive 404 for both item metadata and content.
    for (const tok of [null, otherToken]) {
      const hiddenMeta = await getItem(
        makeRequest(`http://localhost/api/market/items/${item.id}`, { token: tok }),
        { params: Promise.resolve({ id: item.id }) },
      )
      expect(hiddenMeta.status).toBe(404)

      const hiddenContent = await getContent(
        makeRequest(`http://localhost/api/market/items/${item.id}/content`, { token: tok }),
        { params: Promise.resolve({ id: item.id }) },
      )
      expect(hiddenContent.status).toBe(404)
    }

    // Non-owner PATCH/DELETE on HIDDEN item -> 404 (does not leak existence).
    expect(
      (
        await patchItem(
          makeRequest(`http://localhost/api/market/items/${item.id}`, {
            method: 'PATCH',
            token: otherToken,
            body: JSON.stringify({ name: '偷改隐藏项' }),
          }),
          { params: Promise.resolve({ id: item.id }) },
        )
      ).status,
    ).toBe(404)
    expect(
      (
        await deleteItem(
          makeRequest(`http://localhost/api/market/items/${item.id}`, {
            method: 'DELETE',
            token: otherToken,
          }),
          { params: Promise.resolve({ id: item.id }) },
        )
      ).status,
    ).toBe(404)

    // Owner and admin CAN read HIDDEN item & content with private, no-store.
    for (const tok of [ownerToken, adminToken]) {
      const okMeta = await getItem(
        makeRequest(`http://localhost/api/market/items/${item.id}`, { token: tok }),
        { params: Promise.resolve({ id: item.id }) },
      )
      expect(okMeta.status).toBe(200)
      expect(okMeta.headers.get('cache-control')).toBe('private, no-store')

      const okContent = await getContent(
        makeRequest(`http://localhost/api/market/items/${item.id}/content`, { token: tok }),
        { params: Promise.resolve({ id: item.id }) },
      )
      expect(okContent.status).toBe(200)
      expect(okContent.headers.get('cache-control')).toBe('private, no-store')
    }

    // Owner sees HIDDEN item with note in /mine.
    setAuth(ownerToken)
    const mineRes = await listMine()
    expect(mineRes.status).toBe(200)
    const mineBody = await mineRes.json()
    expect(mineBody.limit).toBe(MARKET_ITEM_LIMIT)
    expect(mineBody.items[0].status).toBe('HIDDEN')
    expect(mineBody.items[0].note).toBe('包含广告信息')

    // Owner PATCHes HIDDEN item -> stays HIDDEN, content & hash updated.
    const ownerPatch = await patchItem(
      makeRequest(`http://localhost/api/market/items/${item.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ name: '修改后名称', description: '已整改' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(ownerPatch.status).toBe(200)
    const patchedBody = await ownerPatch.json()
    expect(patchedBody.item.status).toBe('HIDDEN')
    expect(patchedBody.item.name).toBe('修改后名称')
    expect(patchedBody.item.contentHash).not.toBe(item.contentHash)

    // Admin restores item (`show`) -> PUBLISHED, note null, visible again.
    const showRes = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'show' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(showRes.status).toBe(200)
    expect((await showRes.json()).item.status).toBe('PUBLISHED')

    // Report again, then admin dismiss_reports -> removed from reported list.
    await reportItem(
      makeRequest(`http://localhost/api/market/items/${item.id}/report`, {
        method: 'POST',
        headers: { 'x-real-ip': '203.0.113.55' },
        body: JSON.stringify({ reason: 'other', detail: '误报' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    const dismissRes = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'dismiss_reports' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(dismissRes.status).toBe(200)
    const afterDismiss = await adminList(
      makeRequest('http://localhost/api/admin/market?filter=reported', { token: adminToken }),
    )
    expect((await afterDismiss.json()).items).toHaveLength(0)

    // Owner DELETE -> 204, gone from DB.
    const delRes = await deleteItem(
      makeRequest(`http://localhost/api/market/items/${item.id}`, {
        method: 'DELETE',
        token: ownerToken,
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(delRes.status).toBe(204)

    const afterDel = await getItem(
      makeRequest(`http://localhost/api/market/items/${item.id}`),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(afterDel.status).toBe(404)
  })

  it('escapes %, _, and \\ literally in search q', async () => {
    const names = ['plain alpha', '100% pct', 'under_score', 'back\\slash']
    for (let i = 0; i < names.length; i++) {
      const res = await postItem(
        makeRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: JSON.stringify({
            kind: 'theme',
            name: names[i],
            content: sampleTheme(`esc-${i}`),
          }),
        }),
      )
      expect(res.status).toBe(201)
    }

    const pctRes = await listItems(
      makeRequest('http://localhost/api/market/items?kind=theme&q=%25', {
        headers: { 'x-real-ip': '203.0.113.201' },
      }),
    )
    expect(((await pctRes.json()) as { items: Array<{ name: string }> }).items.map((x) => x.name)).toEqual([
      '100% pct',
    ])

    const underRes = await listItems(
      makeRequest('http://localhost/api/market/items?kind=theme&q=_', {
        headers: { 'x-real-ip': '203.0.113.201' },
      }),
    )
    expect(((await underRes.json()) as { items: Array<{ name: string }> }).items.map((x) => x.name)).toEqual([
      'under_score',
    ])

    const slashRes = await listItems(
      makeRequest('http://localhost/api/market/items?kind=theme&q=%5C', {
        headers: { 'x-real-ip': '203.0.113.201' },
      }),
    )
    expect(((await slashRes.json()) as { items: Array<{ name: string }> }).items.map((x) => x.name)).toEqual([
      'back\\slash',
    ])
  })

  it('deduplicates open reports per reporter, caps at 20 per item, and returns bounded reports + count to admin', async () => {
    const createRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '举报上限测试',
          content: sampleTheme('repcap'),
        }),
      }),
    )
    expect(createRes.status).toBe(201)
    const { item } = await createRes.json()

    // Unauthenticated report with no client IP returns 204 and writes nothing.
    const bucketsBefore = await prisma.rateLimitBucket.count()
    const noIpReport = await reportItem(
      makeRequest(`http://localhost/api/market/items/${item.id}/report`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'spam', detail: 'no ip' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(noIpReport.status).toBe(204)
    expect(await prisma.marketReport.count({ where: { itemId: item.id } })).toBe(0)
    expect(await prisma.rateLimitBucket.count()).toBe(bucketsBefore)

    // Same anonymous IP reporting twice writes only 1 row.
    for (let i = 0; i < 2; i++) {
      const r = await reportItem(
        makeRequest(`http://localhost/api/market/items/${item.id}/report`, {
          method: 'POST',
          headers: { 'x-real-ip': '198.51.100.1' },
          body: JSON.stringify({ reason: 'spam', detail: `dup ${i}` }),
        }),
        { params: Promise.resolve({ id: item.id }) },
      )
      expect(r.status).toBe(204)
    }
    expect(await prisma.marketReport.count({ where: { itemId: item.id, handled: false } })).toBe(1)

    // Same logged-in user reporting twice writes only 1 additional row.
    for (let i = 0; i < 2; i++) {
      const r = await reportItem(
        makeRequest(`http://localhost/api/market/items/${item.id}/report`, {
          method: 'POST',
          token: otherToken,
          headers: { 'x-real-ip': `198.51.100.${50 + i}` },
          body: JSON.stringify({ reason: 'other' }),
        }),
        { params: Promise.resolve({ id: item.id }) },
      )
      expect(r.status).toBe(204)
    }
    expect(await prisma.marketReport.count({ where: { itemId: item.id, handled: false } })).toBe(2)

    // 25 more distinct IPs -> all return 204, total open reports capped at 20.
    for (let i = 2; i <= 26; i++) {
      const r = await reportItem(
        makeRequest(`http://localhost/api/market/items/${item.id}/report`, {
          method: 'POST',
          headers: { 'x-real-ip': `198.51.100.${i}` },
          body: JSON.stringify({ reason: 'spam' }),
        }),
        { params: Promise.resolve({ id: item.id }) },
      )
      expect(r.status).toBe(204)
    }
    expect(await prisma.marketReport.count({ where: { itemId: item.id, handled: false } })).toBe(20)

    // Admin sees <= 20 reports plus openReportCount.
    const admRes = await adminList(
      makeRequest('http://localhost/api/admin/market?filter=reported', { token: adminToken }),
    )
    expect(admRes.status).toBe(200)
    const admBody = await admRes.json()
    expect(admBody.items[0].reports).toHaveLength(20)
    expect(admBody.items[0].openReportCount).toBe(20)
  })

  it('rate-limits public reads in memory per IP and returns Cache-Control: no-store on admin 401/403', async () => {
    // Admin 401 and 403 must include Cache-Control: no-store.
    const adminUnauth = await adminList(makeRequest('http://localhost/api/admin/market'))
    expect(adminUnauth.status).toBe(401)
    expect(adminUnauth.headers.get('cache-control')).toContain('no-store')

    const adminForbidden = await adminList(
      makeRequest('http://localhost/api/admin/market', { token: otherToken }),
    )
    expect(adminForbidden.status).toBe(403)
    expect(adminForbidden.headers.get('cache-control')).toContain('no-store')

    // Public read rate limit: 120/min per IP -> 121st gets 429 + Retry-After, no DB bucket row written.
    const burstIp = '203.0.113.250'
    for (let i = 0; i < 120; i++) {
      const res = await listItems(
        makeRequest('http://localhost/api/market/items?kind=theme', {
          headers: { 'x-real-ip': burstIp },
        }),
      )
      expect(res.status).toBe(200)
      expect(res.headers.get('cache-control')).toBe('public, max-age=60')
    }
    const limited = await listItems(
      makeRequest('http://localhost/api/market/items?kind=theme', {
        headers: { 'x-real-ip': burstIp },
      }),
    )
    expect(limited.status).toBe(429)
    expect((await limited.json()).code).toBe('rate_limited')
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    expect(await prisma.rateLimitBucket.count()).toBe(0)

    // Requests with no known client IP are not grouped into one shared bucket.
    for (let i = 0; i < 125; i++) {
      const res = await listItems(makeRequest('http://localhost/api/market/items?kind=theme'))
      expect(res.status).toBe(200)
    }
  })

  it('prevents deleting a HIDDEN item to republish it and excludes HIDDEN items from the 30-item limit', async () => {
    // Seed 29 PUBLISHED + 1 HIDDEN item for owner.
    const hiddenContent = sampleTheme('hidden-one')
    const createdHidden = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '被隐藏主题',
          content: hiddenContent,
        }),
      }),
    )
    expect(createdHidden.status).toBe(201)
    const { item: hiddenItem } = await createdHidden.json()

    const hideRes = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${hiddenItem.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: '违规内容' }),
      }),
      { params: Promise.resolve({ id: hiddenItem.id }) },
    )
    expect(hideRes.status).toBe(200)

    // Owner cannot DELETE a HIDDEN item -> 403 forbidden.
    const delHidden = await deleteItem(
      makeRequest(`http://localhost/api/market/items/${hiddenItem.id}`, {
        method: 'DELETE',
        token: ownerToken,
      }),
      { params: Promise.resolve({ id: hiddenItem.id }) },
    )
    expect(delHidden.status).toBe(403)
    expect((await delHidden.json()).code).toBe('forbidden')

    // Re-uploading the identical content returns 200 with HIDDEN (never republished).
    const reupload = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '被隐藏主题',
          content: hiddenContent,
        }),
      }),
    )
    expect(reupload.status).toBe(200)
    expect((await reupload.json()).item.status).toBe('HIDDEN')

    // Seed 29 PUBLISHED items; the 1 HIDDEN item does NOT count against the 30 limit.
    const baseTime = new Date('2026-12-28T01:00:00.000Z')
    await prisma.marketItem.createMany({
      data: Array.from({ length: MARKET_ITEM_LIMIT - 1 }, (_, i) => {
        const content = sampleTheme(`pub-${i}`)
        return {
          id: `pub_item_${String(i).padStart(2, '0')}`,
          userId: owner.id,
          kind: 'theme' as const,
          name: `Published ${i}`,
          description: '',
          formatVersion: 3,
          content,
          contentHash: createHash('sha256').update(content).digest('hex'),
          contentBytes: Buffer.byteLength(content, 'utf8'),
          status: 'PUBLISHED' as const,
          publishedAt: new Date(baseTime.getTime() + i * 1000),
        }
      }),
    })

    // 30th PUBLISHED upload succeeds (201) despite the 1 HIDDEN row.
    const thirtieth = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '第30个已发布',
          content: sampleTheme('pub-30th'),
        }),
      }),
    )
    expect(thirtieth.status).toBe(201)

    // 31st PUBLISHED upload fails with 409 limit_reached.
    const thirtyFirst = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '第31个超限',
          content: sampleTheme('pub-31st'),
        }),
      }),
    )
    expect(thirtyFirst.status).toBe(409)
    expect((await thirtyFirst.json()).code).toBe('limit_reached')
  })
})
