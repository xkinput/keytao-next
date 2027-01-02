import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signToken } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { createTestUser } from '@/lib/test/helpers'
import {
  MARKET_DOWNLOAD_RATE_LIMIT,
  MARKET_ITEM_LIMIT,
  MARKET_LIKE_RATE_LIMIT,
  MARKET_UPLOAD_MAX_REQUEST_BYTES,
} from '@/lib/services/market'
import {
  collectMarketFileGarbage,
  MARKET_PACKAGE_LINK_MAX_AGE_MS,
  MARKET_SCHEME_LIMIT,
  MARKET_SCHEME_MAX_PACKAGE_BYTES,
  MARKET_SCHEME_OPEN_UPLOAD_LIMIT,
} from '@/lib/services/marketScheme'
import { PACKAGE_UPLOAD_RETENTION_MS } from '@/lib/schemeSync'
import { resetPredictionGuardState } from '@/lib/services/aiPredictGuard'
import schemeFilesWorker, {
  type ObjectMetadata,
  type R2BucketBinding,
} from '@/workers/scheme-files/src/index'
import {
  handleCdnRequest,
  type R2ObjectBody,
  type R2ObjectMeta,
} from '@/workers/public-cdn/src/index'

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
import { POST as downloadItem } from '@/app/api/market/items/[id]/download/route'
import { PUT as likeItem } from '@/app/api/market/items/[id]/like/route'
import { GET as listMarks } from '@/app/api/market/marks/route'
import { GET as listMine } from '@/app/api/market/mine/route'
import { POST as postPackage } from '@/app/api/market/packages/route'
import { GET as adminList } from '@/app/api/admin/market/route'
import { POST as adminModerate } from '@/app/api/admin/market/[id]/route'

const TEST_FILES_SECRET = 'integration-test-market-files-secret'

interface StoredObject {
  bytes: Uint8Array
  sha256: string
  sha256Buf: ArrayBuffer
  contentType: string
}

class InMemoryR2Bucket implements R2BucketBinding {
  readonly objects = new Map<string, StoredObject>()

  async head(key: string): Promise<(ObjectMetadata & R2ObjectMeta) | null> {
    const obj = this.objects.get(key)
    if (!obj) return null
    return {
      size: obj.bytes.byteLength,
      httpEtag: `"${obj.sha256}"`,
      checksums: { sha256: obj.sha256Buf.slice(0) },
      httpMetadata: { contentType: obj.contentType },
    }
  }

  async get(
    key: string,
  ): Promise<(ObjectMetadata & R2ObjectBody & { body: ReadableStream<Uint8Array> }) | null> {
    const obj = this.objects.get(key)
    if (!obj) return null
    const copy = new Uint8Array(obj.bytes)
    return {
      size: obj.bytes.byteLength,
      httpEtag: `"${obj.sha256}"`,
      checksums: { sha256: obj.sha256Buf.slice(0) },
      httpMetadata: { contentType: obj.contentType },
      body: new Response(copy).body!,
    }
  }

  async put(
    key: string,
    body: ReadableStream<Uint8Array>,
    options: {
      sha256: string
      httpMetadata: { contentType: string }
      onlyIf?: { etagDoesNotMatch: string }
    },
  ): Promise<ObjectMetadata | null> {
    if (options.onlyIf?.etagDoesNotMatch === '*' && this.objects.has(key)) {
      await body.cancel().catch(() => {})
      return null
    }
    const buf = new Uint8Array(await new Response(body).arrayBuffer())
    const digest = createHash('sha256').update(buf).digest()
    const actualSha256 = digest.toString('hex')
    if (actualSha256 !== options.sha256) {
      throw new Error(`Checksum mismatch: expected ${options.sha256}, got ${actualSha256}`)
    }
    const sha256Buf = digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength)
    this.objects.set(key, {
      bytes: buf,
      sha256: actualSha256,
      sha256Buf,
      contentType: options.httpMetadata.contentType,
    })
    return { size: buf.byteLength, checksums: { sha256: sha256Buf.slice(0) } }
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key)
  }
}

function sampleSchemeInfo(tag: string, overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    version: 1,
    schemas: [
      {
        id: `wubi_${tag}`,
        name: `五笔 ${tag}`,
        version: '3.2',
        authors: ['林间松'],
        description: `五笔测试方案 ${tag}`,
        switches: [
          ['中文', '西文'],
          ['半角', '全角'],
        ],
        pageSize: 5,
        reverseLookup: ['拼音'],
        dependencies: ['pinyin_simp'],
      },
    ],
    entryCount: 124000,
    hasScripts: false,
    files: [{ name: `wubi_${tag}.schema.yaml`, size: 5120 }],
    fileCount: 9,
    totalBytes: 5242880,
    ...overrides,
  })
}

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
  let privateBucket: InMemoryR2Bucket
  let cdnBucket: InMemoryR2Bucket
  let storageFault: ((url: URL, method: string) => Response | null) | null

  beforeEach(async () => {
    privateBucket = new InMemoryR2Bucket()
    cdnBucket = new InMemoryR2Bucket()
    storageFault = null
    vi.stubEnv('FILES_SIGNING_SECRET', TEST_FILES_SECRET)
    vi.stubEnv('FILES_BASE_URL', 'https://files.keytao.rea.ink')
    vi.stubEnv('CDN_PUBLIC_BASE_URL', 'https://dl.keytao.rea.ink')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const rawReq = input instanceof Request ? input : new Request(input, init)
        const url = new URL(rawReq.url)
        // happy-dom strips forbidden headers like Content-Length from Request; preserve them for Worker tests.
        let req = rawReq
        if (!(input instanceof Request) && init?.headers) {
          const preservedHeaders = new Headers(init.headers)
          if (!rawReq.headers.has('content-length') && preservedHeaders.has('content-length')) {
            const bodyStream =
              init.body !== undefined && init.body !== null
                ? new Response(init.body).body
                : null
            req = {
              url: rawReq.url,
              method: rawReq.method,
              headers: preservedHeaders,
              body: bodyStream,
            } as unknown as Request
          }
        }
        if (storageFault) {
          const faultResponse = storageFault(url, req.method)
          if (faultResponse) return faultResponse
        }
        if (url.origin === 'https://files.keytao.rea.ink') {
          return await schemeFilesWorker.fetch(req, {
            FILES_SIGNING_SECRET: TEST_FILES_SECRET,
            BUCKET: privateBucket,
            CDN: cdnBucket,
          })
        }
        if (url.origin === 'https://dl.keytao.rea.ink') {
          return await handleCdnRequest(req, { BUCKET: cdnBucket }, undefined, null)
        }
        throw new Error(`Unexpected fetch in marketApi test: ${req.url}`)
      }),
    )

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

  afterEach(async () => {
    setAuth(null)
    resetPredictionGuardState()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await prisma.marketFile.deleteMany()
    await prisma.schemePackage.deleteMany()
  })

  async function uploadSchemePackage(token: string, zipContent: string) {
    const bytes = Buffer.from(zipContent, 'utf8')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const pkgRes = await postPackage(
      makeRequest('http://localhost/api/market/packages', {
        method: 'POST',
        token,
        body: JSON.stringify({ size: bytes.byteLength, sha256 }),
      }),
    )
    expect(pkgRes.status).toBe(201)
    const { packageId, uploadUrl, headers } = await pkgRes.json()
    const putRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers,
      body: bytes,
    })
    expect(putRes.status).toBe(201)
    return { packageId: packageId as string, sha256, size: bytes.byteLength, bytes }
  }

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
    const mineRes = await listMine(makeRequest('http://localhost/api/market/mine', { token: ownerToken }))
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

  it('tracks downloads, likes, marks, sorting, takeovers, concurrency, and banned/deleted users accurately', async () => {
    const third = await createTestUser({
      name: 'secret_login_third',
      email: 'test_market_third@example.com',
    })
    const thirdToken = await signToken({ id: third.id, name: third.name!, tv: 0 })

    // Create item and verify downloadCount & likeCount appear in POST, GET single, GET list, GET mine, PATCH.
    const createRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '统计测试主题',
          description: '初始',
          content: sampleTheme('stats-1'),
        }),
      }),
    )
    expect(createRes.status).toBe(201)
    const { item } = await createRes.json()
    expect(item.downloadCount).toBe(0)
    expect(item.likeCount).toBe(0)

    // GET content does not count as a download.
    const contentRes = await getContent(
      makeRequest(`http://localhost/api/market/items/${item.id}/content`, {
        headers: { 'x-real-ip': '198.51.100.10' },
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(contentRes.status).toBe(200)
    expect(await prisma.marketDownload.count({ where: { itemId: item.id } })).toBe(0)

    // Anonymous download with no IP -> 200, writes nothing (no download row, no rate limit bucket).
    const bucketsBefore = await prisma.rateLimitBucket.count()
    const noIpDl = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${item.id}/download`, { method: 'POST' }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(noIpDl.status).toBe(200)
    expect(noIpDl.headers.get('cache-control')).toBe('private, no-store')
    expect(await noIpDl.json()).toEqual({ downloadCount: 0, likeCount: 0, liked: false })
    expect(await prisma.marketDownload.count({ where: { itemId: item.id } })).toBe(0)
    expect(await prisma.rateLimitBucket.count()).toBe(bucketsBefore)

    // Author's own download IS counted; author still cannot like (403 own_item).
    const ownDl = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${item.id}/download`, {
        method: 'POST',
        token: ownerToken,
        headers: { 'x-real-ip': '198.51.100.11' },
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(ownDl.status).toBe(200)
    expect(await ownDl.json()).toEqual({ downloadCount: 1, likeCount: 0, liked: false })
    expect(await prisma.marketDownload.count({ where: { itemId: item.id } })).toBe(1)

    const ownLike = await likeItem(
      makeRequest(`http://localhost/api/market/items/${item.id}/like`, {
        method: 'PUT',
        token: ownerToken,
        body: JSON.stringify({ liked: true }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(ownLike.status).toBe(403)
    expect((await ownLike.json()).code).toBe('own_item')

    // Like without download -> 409 not_downloaded.
    const noDlLike = await likeItem(
      makeRequest(`http://localhost/api/market/items/${item.id}/like`, {
        method: 'PUT',
        token: otherToken,
        body: JSON.stringify({ liked: true }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(noDlLike.status).toBe(409)
    expect((await noDlLike.json()).code).toBe('not_downloaded')

    // Anonymous download from shared IP, then 5 parallel signed-in takeovers by `other` from same IP -> count stays 2!
    const sharedIp = '198.51.100.77'
    const anonDl = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${item.id}/download`, {
        method: 'POST',
        headers: { 'x-real-ip': sharedIp },
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(anonDl.status).toBe(200)
    expect(await anonDl.json()).toEqual({ downloadCount: 2, likeCount: 0, liked: false })

    const takeoverResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        downloadItem(
          makeRequest(`http://localhost/api/market/items/${item.id}/download`, {
            method: 'POST',
            token: otherToken,
            headers: { 'x-real-ip': sharedIp },
          }),
          { params: Promise.resolve({ id: item.id }) },
        ),
      ),
    )
    for (const res of takeoverResults) {
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ downloadCount: 2, likeCount: 0, liked: false })
    }
    const rowsAfterTakeover = await prisma.marketDownload.findMany({
      where: { itemId: item.id },
      orderBy: { actorKey: 'asc' },
    })
    expect(rowsAfterTakeover).toHaveLength(2)
    const otherRow = rowsAfterTakeover.find((row) => row.userId === other.id)
    expect(otherRow).toBeDefined()
    expect(otherRow!.actorKey).toBe(`u:${other.id}`)

    // Another signed-in user (`third`) behind the SAME IP still counts (+1 -> 3)!
    const thirdDl = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${item.id}/download`, {
        method: 'POST',
        token: thirdToken,
        headers: { 'x-real-ip': sharedIp },
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(thirdDl.status).toBe(200)
    expect(await thirdDl.json()).toEqual({ downloadCount: 3, likeCount: 0, liked: false })

    // 30 parallel downloads by one signed-in user (`other`) on a fresh item -> count 1!
    const createRes2 = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '并发测试主题',
          content: sampleTheme('stats-2'),
        }),
      }),
    )
    const { item: item2 } = await createRes2.json()
    const parallelDl = await Promise.all(
      Array.from({ length: 30 }, () =>
        downloadItem(
          makeRequest(`http://localhost/api/market/items/${item2.id}/download`, {
            method: 'POST',
            token: otherToken,
            headers: { 'x-real-ip': '198.51.100.88' },
          }),
          { params: Promise.resolve({ id: item2.id }) },
        ),
      ),
    )
    for (const res of parallelDl) {
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ downloadCount: 1, likeCount: 0, liked: false })
    }

    // 30 parallel likes by `other` on item2 -> count 1!
    const parallelLikes = await Promise.all(
      Array.from({ length: 30 }, () =>
        likeItem(
          makeRequest(`http://localhost/api/market/items/${item2.id}/like`, {
            method: 'PUT',
            token: otherToken,
            body: JSON.stringify({ liked: true }),
          }),
          { params: Promise.resolve({ id: item2.id }) },
        ),
      ),
    )
    for (const res of parallelLikes) {
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ downloadCount: 1, likeCount: 1, liked: true })
    }

    // Toggle like / unlike 20 times sequentially -> ends at liked: false, likeCount: 0.
    for (let i = 0; i < 20; i++) {
      const nextLiked = i % 2 === 1 // i=0 -> false, i=1 -> true, ..., i=18 -> false, i=19 -> true
      const toggleRes = await likeItem(
        makeRequest(`http://localhost/api/market/items/${item2.id}/like`, {
          method: 'PUT',
          token: otherToken,
          body: JSON.stringify({ liked: nextLiked }),
        }),
        { params: Promise.resolve({ id: item2.id }) },
      )
      expect(toggleRes.status).toBe(200)
      expect(await toggleRes.json()).toEqual({
        downloadCount: 1,
        likeCount: nextLiked ? 1 : 0,
        liked: nextLiked,
      })
    }
    // One more unlike so item2 ends at 0 likes, while item1 gets liked by `other` (1 like).
    const finalUnlike = await likeItem(
      makeRequest(`http://localhost/api/market/items/${item2.id}/like`, {
        method: 'PUT',
        token: otherToken,
        body: JSON.stringify({ liked: false }),
      }),
      { params: Promise.resolve({ id: item2.id }) },
    )
    expect(finalUnlike.status).toBe(200)
    expect(await finalUnlike.json()).toEqual({ downloadCount: 1, likeCount: 0, liked: false })

    const likeItem1 = await likeItem(
      makeRequest(`http://localhost/api/market/items/${item.id}/like`, {
        method: 'PUT',
        token: otherToken,
        body: JSON.stringify({ liked: true }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(likeItem1.status).toBe(200)
    expect(await likeItem1.json()).toEqual({ downloadCount: 3, likeCount: 1, liked: true })

    // Verify GET /marks returns published downloaded items newest first.
    setAuth(otherToken)
    const marksRes = await listMarks()
    expect(marksRes.status).toBe(200)
    expect(marksRes.headers.get('cache-control')).toBe('private, no-store')
    expect(await marksRes.json()).toEqual({
      items: [
        { id: item2.id, liked: false },
        { id: item.id, liked: true },
      ],
    })

    // Verify item responses on single, mine, PATCH include downloadCount & likeCount.
    const singleRes = await getItem(
      makeRequest(`http://localhost/api/market/items/${item.id}`),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect((await singleRes.json()).item).toMatchObject({ downloadCount: 3, likeCount: 1 })

    setAuth(ownerToken)
    const mineRes = await listMine(makeRequest('http://localhost/api/market/mine', { token: ownerToken }))
    const mineBody = (await mineRes.json()) as { items: Array<{ id: string; downloadCount: number; likeCount: number }> }
    expect(mineBody.items.find((x) => x.id === item.id)).toMatchObject({
      downloadCount: 3,
      likeCount: 1,
    })

    const patchRes = await patchItem(
      makeRequest(`http://localhost/api/market/items/${item.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ description: '更新说明' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect((await patchRes.json()).item).toMatchObject({ downloadCount: 3, likeCount: 1 })

    // Sorting by downloads / likes / newest + cursor paging + old cursor + cross-sort rejection.
    const sortDownloads = await listItems(
      makeRequest('http://localhost/api/market/items?kind=theme&sort=downloads&limit=1'),
    )
    expect(sortDownloads.status).toBe(200)
    expect(sortDownloads.headers.get('cache-control')).toBe('public, max-age=60')
    const dlPage1 = (await sortDownloads.json()) as {
      items: Array<{ id: string; downloadCount: number }>
      nextCursor: string | null
    }
    expect(dlPage1.items.map((x) => x.id)).toEqual([item.id])
    expect(dlPage1.nextCursor).toBeTruthy()

    const dlPage2Res = await listItems(
      makeRequest(
        `http://localhost/api/market/items?kind=theme&sort=downloads&limit=1&cursor=${encodeURIComponent(dlPage1.nextCursor!)}`,
      ),
    )
    const dlPage2 = (await dlPage2Res.json()) as {
      items: Array<{ id: string }>
      nextCursor: string | null
    }
    expect(dlPage2.items.map((x) => x.id)).toEqual([item2.id])
    expect(dlPage2.nextCursor).toBeNull()

    // Cross-sort cursor rejected.
    const wrongSort = await listItems(
      makeRequest(
        `http://localhost/api/market/items?kind=theme&sort=likes&cursor=${encodeURIComponent(dlPage1.nextCursor!)}`,
      ),
    )
    expect(wrongSort.status).toBe(400)
    expect((await wrongSort.json()).code).toBe('invalid')

    // Final invariant before deleting a test user: counters on both items equal actual rows in market_downloads.
    for (const checkId of [item.id, item2.id]) {
      const [dbItem, dlRows, likeRows] = await Promise.all([
        prisma.marketItem.findUniqueOrThrow({ where: { id: checkId } }),
        prisma.marketDownload.count({ where: { itemId: checkId } }),
        prisma.marketDownload.count({ where: { itemId: checkId, likedAt: { not: null } } }),
      ])
      expect(dbItem.downloadCount).toBe(dlRows)
      expect(dbItem.likeCount).toBe(likeRows)
    }

    // 30 parallel anonymous downloads from one IP on a fresh item -> count 1, counters match rows.
    const createRes3 = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '匿名并发主题',
          content: sampleTheme('stats-3'),
        }),
      }),
    )
    const { item: item3 } = await createRes3.json()
    const anonParallel = await Promise.all(
      Array.from({ length: 30 }, () =>
        downloadItem(
          makeRequest(`http://localhost/api/market/items/${item3.id}/download`, {
            method: 'POST',
            headers: { 'x-real-ip': '198.51.100.123' },
          }),
          { params: Promise.resolve({ id: item3.id }) },
        ),
      ),
    )
    for (const res of anonParallel) {
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ downloadCount: 1, likeCount: 0, liked: false })
    }
    expect(await prisma.marketDownload.count({ where: { itemId: item3.id } })).toBe(1)
    expect((await prisma.marketItem.findUniqueOrThrow({ where: { id: item3.id } })).downloadCount).toBe(1)

    // sort=likes ordering & legacy cursor on sort=newest + paging stability while counts change.
    const sortLikesRes = await listItems(
      makeRequest('http://localhost/api/market/items?kind=theme&sort=likes&limit=2'),
    )
    expect(sortLikesRes.status).toBe(200)
    const sortLikesBody = (await sortLikesRes.json()) as {
      items: Array<{ id: string; likeCount: number }>
      nextCursor: string | null
    }
    expect(sortLikesBody.items[0].id).toBe(item.id)
    expect(sortLikesBody.items[0].likeCount).toBe(1)

    const legacyCursor = Buffer.from(
      JSON.stringify({ p: item3.publishedAt, i: item3.id }),
      'utf8',
    ).toString('base64url')
    const legacyNewest = await listItems(
      makeRequest(
        `http://localhost/api/market/items?kind=theme&sort=newest&cursor=${encodeURIComponent(legacyCursor)}`,
      ),
    )
    expect(legacyNewest.status).toBe(200)
    const legacyDownloads = await listItems(
      makeRequest(
        `http://localhost/api/market/items?kind=theme&sort=downloads&cursor=${encodeURIComponent(legacyCursor)}`,
      ),
    )
    expect(legacyDownloads.status).toBe(400)
    expect((await legacyDownloads.json()).code).toBe('invalid')

    // Hide item2 -> download and like return 404, and item2 disappears from GET /marks.
    await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item2.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: '测试隐藏' }),
      }),
      { params: Promise.resolve({ id: item2.id }) },
    )
    expect(
      (
        await downloadItem(
          makeRequest(`http://localhost/api/market/items/${item2.id}/download`, {
            method: 'POST',
            token: thirdToken,
            headers: { 'x-real-ip': '198.51.100.99' },
          }),
          { params: Promise.resolve({ id: item2.id }) },
        )
      ).status,
    ).toBe(404)
    expect(
      (
        await likeItem(
          makeRequest(`http://localhost/api/market/items/${item2.id}/like`, {
            method: 'PUT',
            token: otherToken,
            body: JSON.stringify({ liked: true }),
          }),
          { params: Promise.resolve({ id: item2.id }) },
        )
      ).status,
    ).toBe(404)
    setAuth(otherToken)
    const marksAfterHide = await listMarks()
    expect(await marksAfterHide.json()).toEqual({ items: [{ id: item.id, liked: true }] })

    // Banned and deleted users cannot like or read marks (401 unauthorized).
    await prisma.user.update({ where: { id: third.id }, data: { status: 'BANNED' } })
    const bannedLike = await likeItem(
      makeRequest(`http://localhost/api/market/items/${item.id}/like`, {
        method: 'PUT',
        token: thirdToken,
        body: JSON.stringify({ liked: true }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(bannedLike.status).toBe(401)
    expect((await bannedLike.json()).code).toBe('unauthorized')

    await prisma.user.delete({ where: { id: third.id } })
    const deletedLike = await likeItem(
      makeRequest(`http://localhost/api/market/items/${item.id}/like`, {
        method: 'PUT',
        token: thirdToken,
        body: JSON.stringify({ liked: true }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(deletedLike.status).toBe(401)
    expect((await deletedLike.json()).code).toBe('unauthorized')

    // Rate limit enforcement for downloads (60/h) and likes (120/h) with fresh user.
    // A login that no longer works must not count as one more, anonymous person.
    const beforeStale = await prisma.marketItem.findUniqueOrThrow({ where: { id: item2.id } })
    const stale = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${item2.id}/download`, {
        method: 'POST',
        token: 'not-a-valid-token',
        headers: { 'x-real-ip': '203.0.113.77' },
      }),
      { params: Promise.resolve({ id: item2.id }) },
    )
    expect(stale.status).toBe(401)
    const afterStale = await prisma.marketItem.findUniqueOrThrow({ where: { id: item2.id } })
    expect(afterStale.downloadCount).toBe(beforeStale.downloadCount)

    // The times are UTC like every other time in the database, whatever its own time zone is.
    for (const row of await prisma.marketDownload.findMany({ where: { itemId: item2.id } })) {
      expect(Math.abs(Date.now() - row.createAt.getTime())).toBeLessThan(5 * 60 * 1000)
    }

    const badId = await downloadItem(
      makeRequest('http://localhost/api/market/items/x/download', { method: 'POST' }),
      { params: Promise.resolve({ id: 'a\u0000b' }) },
    )
    expect(badId.status).toBe(404)

    const rateUser = await createTestUser({
      name: 'secret_login_rate',
      email: 'test_market_rate@example.com',
    })
    const rateToken = await signToken({ id: rateUser.id, name: rateUser.name!, tv: 0 })
    await prisma.rateLimitBucket.createMany({
      data: [
        {
          key: `market:download:user:${rateUser.id}`,
          windowStart: new Date(Math.floor(Date.now() / (60 * 60 * 1000)) * (60 * 60 * 1000)),
          count: MARKET_DOWNLOAD_RATE_LIMIT,
        },
        {
          key: `market:like:user:${rateUser.id}`,
          windowStart: new Date(Math.floor(Date.now() / (60 * 60 * 1000)) * (60 * 60 * 1000)),
          count: MARKET_LIKE_RATE_LIMIT,
        },
      ],
    })
    const dlLimited = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${item.id}/download`, {
        method: 'POST',
        token: rateToken,
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(dlLimited.status).toBe(429)
    expect((await dlLimited.json()).code).toBe('rate_limited')
    expect(Number(dlLimited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)

    const likeLimited = await likeItem(
      makeRequest(`http://localhost/api/market/items/${item.id}/like`, {
        method: 'PUT',
        token: rateToken,
        body: JSON.stringify({ liked: true }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(likeLimited.status).toBe(429)
    expect((await likeLimited.json()).code).toBe('rate_limited')
    expect(Number(likeLimited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)

    // Final invariant on untouched items: counters equal actual rows in market_downloads.
    for (const checkId of [item2.id, item3.id]) {
      const [dbItem, dlCount, likeCount] = await Promise.all([
        prisma.marketItem.findUniqueOrThrow({ where: { id: checkId } }),
        prisma.marketDownload.count({ where: { itemId: checkId } }),
        prisma.marketDownload.count({ where: { itemId: checkId, likedAt: { not: null } } }),
      ])
      expect(dbItem.downloadCount).toBe(dlCount)
      expect(dbItem.likeCount).toBe(likeCount)
    }
  })

  it('counts downloads once per platform up to five per person, including authors, multi-row likes, and deduplicated marks', async () => {
    const createTheme = async (tag: string, name: string) => {
      const res = await postItem(
        makeRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: JSON.stringify({
            kind: 'theme',
            name,
            content: sampleTheme(tag),
          }),
        }),
      )
      expect(res.status).toBe(201)
      return ((await res.json()) as { item: { id: string } }).item
    }

    const assertCounterRowInvariant = async (itemIds: string[]) => {
      for (const itemId of itemIds) {
        const [dbItem, dlRows, likeRows] = await Promise.all([
          prisma.marketItem.findUniqueOrThrow({ where: { id: itemId } }),
          prisma.marketDownload.count({ where: { itemId } }),
          prisma.marketDownload.count({ where: { itemId, likedAt: { not: null } } }),
        ])
        expect(dbItem.downloadCount).toBe(dlRows)
        expect(dbItem.likeCount).toBe(likeRows)
      }
    }

    const itemFive = await createTheme('plat-five', '五平台测试')
    const itemCap = await createTheme('plat-cap', '无平台加五平台')
    const itemAnon = await createTheme('plat-anon', '匿名与接管')
    const itemParallel = await createTheme('plat-par', '同平台并发')
    const itemLike = await createTheme('plat-like', '多行喜欢与标记')
    const itemMarksOlder = await createTheme('plat-older', '标记排序旧项')
    const allItemIds = [
      itemFive.id,
      itemCap.id,
      itemAnon.id,
      itemParallel.id,
      itemLike.id,
      itemMarksOlder.id,
    ]

    // 1. Five platforms = 5; same platform twice = 1.
    const platforms = ['windows', 'macos', 'linux', 'android', 'ios'] as const
    for (let i = 0; i < platforms.length; i++) {
      const platform = platforms[i]
      const res = await downloadItem(
        makeRequest(`http://localhost/api/market/items/${itemFive.id}/download?platform=${platform}`, {
          method: 'POST',
          token: otherToken,
          headers: { 'x-real-ip': '198.51.100.201' },
        }),
        { params: Promise.resolve({ id: itemFive.id }) },
      )
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ downloadCount: i + 1, likeCount: 0, liked: false })
    }
    const repeatMac = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemFive.id}/download?platform=macos`, {
        method: 'POST',
        token: otherToken,
        headers: { 'x-real-ip': '198.51.100.201' },
      }),
      { params: Promise.resolve({ id: itemFive.id }) },
    )
    expect(repeatMac.status).toBe(200)
    expect(await repeatMac.json()).toEqual({ downloadCount: 5, likeCount: 0, liked: false })
    const fiveRows = await prisma.marketDownload.findMany({
      where: { itemId: itemFive.id, userId: other.id },
      orderBy: { actorKey: 'asc' },
    })
    expect(fiveRows.map((r) => r.actorKey)).toEqual([
      `u:${other.id}:android`,
      `u:${other.id}:ios`,
      `u:${other.id}:linux`,
      `u:${other.id}:macos`,
      `u:${other.id}:windows`,
    ])

    // 2. Author counts per platform too, and still cannot like own item (403 own_item).
    const authorMac = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemFive.id}/download?platform=macos`, {
        method: 'POST',
        token: ownerToken,
        headers: { 'x-real-ip': '198.51.100.202' },
      }),
      { params: Promise.resolve({ id: itemFive.id }) },
    )
    expect(authorMac.status).toBe(200)
    expect(await authorMac.json()).toEqual({ downloadCount: 6, likeCount: 0, liked: false })

    const authorMacAgain = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemFive.id}/download?platform=macos`, {
        method: 'POST',
        token: ownerToken,
        headers: { 'x-real-ip': '198.51.100.202' },
      }),
      { params: Promise.resolve({ id: itemFive.id }) },
    )
    expect(authorMacAgain.status).toBe(200)
    expect(await authorMacAgain.json()).toEqual({ downloadCount: 6, likeCount: 0, liked: false })

    const authorWin = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemFive.id}/download?platform=windows`, {
        method: 'POST',
        token: ownerToken,
        headers: { 'x-real-ip': '198.51.100.202' },
      }),
      { params: Promise.resolve({ id: itemFive.id }) },
    )
    expect(authorWin.status).toBe(200)
    expect(await authorWin.json()).toEqual({ downloadCount: 7, likeCount: 0, liked: false })

    const authorLike = await likeItem(
      makeRequest(`http://localhost/api/market/items/${itemFive.id}/like`, {
        method: 'PUT',
        token: ownerToken,
        body: JSON.stringify({ liked: true }),
      }),
      { params: Promise.resolve({ id: itemFive.id }) },
    )
    expect(authorLike.status).toBe(403)
    expect((await authorLike.json()).code).toBe('own_item')

    // 3. Row without platform plus five platforms = 5 (6th key is not inserted and not counted).
    const noPlatRes = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemCap.id}/download`, {
        method: 'POST',
        token: otherToken,
        headers: { 'x-real-ip': '198.51.100.203' },
      }),
      { params: Promise.resolve({ id: itemCap.id }) },
    )
    expect(noPlatRes.status).toBe(200)
    expect(await noPlatRes.json()).toEqual({ downloadCount: 1, likeCount: 0, liked: false })

    // Unknown platform value falls back to "no platform" and does not add a second row.
    const unknownPlatRes = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemCap.id}/download?platform=freebsd`, {
        method: 'POST',
        token: otherToken,
        headers: { 'x-real-ip': '198.51.100.203' },
      }),
      { params: Promise.resolve({ id: itemCap.id }) },
    )
    expect(unknownPlatRes.status).toBe(200)
    expect(await unknownPlatRes.json()).toEqual({ downloadCount: 1, likeCount: 0, liked: false })

    for (let i = 0; i < platforms.length; i++) {
      const platform = platforms[i]
      const res = await downloadItem(
        makeRequest(`http://localhost/api/market/items/${itemCap.id}/download?platform=${platform}`, {
          method: 'POST',
          token: otherToken,
          headers: { 'x-real-ip': '198.51.100.203' },
        }),
        { params: Promise.resolve({ id: itemCap.id }) },
      )
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        downloadCount: Math.min(5, i + 2),
        likeCount: 0,
        liked: false,
      })
    }
    expect(await prisma.marketDownload.count({ where: { itemId: itemCap.id, userId: other.id } })).toBe(5)

    // Anonymous row without platform + five platforms also caps at 5.
    const anonCapIp = '198.51.100.208'
    for (let i = 0; i < 6; i++) {
      const plat = i === 0 ? '' : platforms[i - 1]
      const res = await downloadItem(
        makeRequest(
          plat
            ? `http://localhost/api/market/items/${itemCap.id}/download?platform=${plat}`
            : `http://localhost/api/market/items/${itemCap.id}/download`,
          {
            method: 'POST',
            headers: { 'x-real-ip': anonCapIp },
          },
        ),
        { params: Promise.resolve({ id: itemCap.id }) },
      )
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        downloadCount: 5 + Math.min(5, i + 1),
        likeCount: 0,
        liked: false,
      })
    }
    expect(await prisma.marketDownload.count({ where: { itemId: itemCap.id, userId: null } })).toBe(5)

    // Even when an anonymous row exists for the 6th platform (ios), a user already at 5 rows does not take it over.
    const anonIosCap = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemCap.id}/download?platform=ios`, {
        method: 'POST',
        headers: { 'x-real-ip': '198.51.100.209' },
      }),
      { params: Promise.resolve({ id: itemCap.id }) },
    )
    expect(await anonIosCap.json()).toEqual({ downloadCount: 11, likeCount: 0, liked: false })
    const capNoTakeover = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemCap.id}/download?platform=ios`, {
        method: 'POST',
        token: otherToken,
        headers: { 'x-real-ip': '198.51.100.209' },
      }),
      { params: Promise.resolve({ id: itemCap.id }) },
    )
    expect(await capNoTakeover.json()).toEqual({ downloadCount: 11, likeCount: 0, liked: false })
    expect(await prisma.marketDownload.count({ where: { itemId: itemCap.id, userId: other.id } })).toBe(5)

    // 4. Not signed in per platform + takeover for the same platform key keeps the number.
    const anonIp = '198.51.100.204'
    const anonMac = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemAnon.id}/download?platform=macos`, {
        method: 'POST',
        headers: { 'x-real-ip': anonIp },
      }),
      { params: Promise.resolve({ id: itemAnon.id }) },
    )
    expect(anonMac.status).toBe(200)
    expect(await anonMac.json()).toEqual({ downloadCount: 1, likeCount: 0, liked: false })

    const anonMacRepeat = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemAnon.id}/download?platform=macos`, {
        method: 'POST',
        headers: { 'x-real-ip': anonIp },
      }),
      { params: Promise.resolve({ id: itemAnon.id }) },
    )
    expect(anonMacRepeat.status).toBe(200)
    expect(await anonMacRepeat.json()).toEqual({ downloadCount: 1, likeCount: 0, liked: false })

    const anonWin = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemAnon.id}/download?platform=windows`, {
        method: 'POST',
        headers: { 'x-real-ip': anonIp },
      }),
      { params: Promise.resolve({ id: itemAnon.id }) },
    )
    expect(anonWin.status).toBe(200)
    expect(await anonWin.json()).toEqual({ downloadCount: 2, likeCount: 0, liked: false })

    // Signed-in download on macos takes over a:<mac>:macos -> u:<id>:macos; count stays 2.
    const takeoverMac = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemAnon.id}/download?platform=macos`, {
        method: 'POST',
        token: otherToken,
        headers: { 'x-real-ip': anonIp },
      }),
      { params: Promise.resolve({ id: itemAnon.id }) },
    )
    expect(takeoverMac.status).toBe(200)
    expect(await takeoverMac.json()).toEqual({ downloadCount: 2, likeCount: 0, liked: false })

    // Signed-in download on linux has no anonymous linux row -> inserts new row -> count becomes 3.
    const signedLinux = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemAnon.id}/download?platform=linux`, {
        method: 'POST',
        token: otherToken,
        headers: { 'x-real-ip': anonIp },
      }),
      { params: Promise.resolve({ id: itemAnon.id }) },
    )
    expect(signedLinux.status).toBe(200)
    expect(await signedLinux.json()).toEqual({ downloadCount: 3, likeCount: 0, liked: false })

    // Signed-in download on windows takes over a:<mac>:windows -> u:<id>:windows; count stays 3.
    const takeoverWin = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemAnon.id}/download?platform=windows`, {
        method: 'POST',
        token: otherToken,
        headers: { 'x-real-ip': anonIp },
      }),
      { params: Promise.resolve({ id: itemAnon.id }) },
    )
    expect(takeoverWin.status).toBe(200)
    expect(await takeoverWin.json()).toEqual({ downloadCount: 3, likeCount: 0, liked: false })

    const anonItemRows = await prisma.marketDownload.findMany({
      where: { itemId: itemAnon.id },
      orderBy: { actorKey: 'asc' },
    })
    expect(anonItemRows.map((r) => r.actorKey)).toEqual([
      `u:${other.id}:linux`,
      `u:${other.id}:macos`,
      `u:${other.id}:windows`,
    ])

    // 5. Parallel requests of one platform count once; parallel requests across 6 keys cap at 5.
    const parallelSamePlatform = await Promise.all(
      Array.from({ length: 20 }, () =>
        downloadItem(
          makeRequest(`http://localhost/api/market/items/${itemParallel.id}/download?platform=macos`, {
            method: 'POST',
            token: otherToken,
            headers: { 'x-real-ip': '198.51.100.205' },
          }),
          { params: Promise.resolve({ id: itemParallel.id }) },
        ),
      ),
    )
    for (const res of parallelSamePlatform) {
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ downloadCount: 1, likeCount: 0, liked: false })
    }
    expect(await prisma.marketDownload.count({ where: { itemId: itemParallel.id } })).toBe(1)

    const parallelSixKeys = await Promise.all(
      ['', 'windows', 'macos', 'linux', 'android', 'ios'].map((plat) =>
        downloadItem(
          makeRequest(
            plat
              ? `http://localhost/api/market/items/${itemParallel.id}/download?platform=${plat}`
              : `http://localhost/api/market/items/${itemParallel.id}/download`,
            {
              method: 'POST',
              token: ownerToken,
              headers: { 'x-real-ip': '198.51.100.206' },
            },
          ),
          { params: Promise.resolve({ id: itemParallel.id }) },
        ),
      ),
    )
    for (const res of parallelSixKeys) {
      expect(res.status).toBe(200)
    }
    expect(await prisma.marketDownload.count({ where: { itemId: itemParallel.id, userId: owner.id } })).toBe(5)
    expect((await prisma.marketItem.findUniqueOrThrow({ where: { id: itemParallel.id } })).downloadCount).toBe(6)

    // 6. Like/unlike with several rows, like given before the second platform.
    const likeDl1 = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemLike.id}/download?platform=macos`, {
        method: 'POST',
        token: otherToken,
        headers: { 'x-real-ip': '198.51.100.207' },
      }),
      { params: Promise.resolve({ id: itemLike.id }) },
    )
    expect(await likeDl1.json()).toEqual({ downloadCount: 1, likeCount: 0, liked: false })

    const likeBeforeSecond = await likeItem(
      makeRequest(`http://localhost/api/market/items/${itemLike.id}/like`, {
        method: 'PUT',
        token: otherToken,
        body: JSON.stringify({ liked: true }),
      }),
      { params: Promise.resolve({ id: itemLike.id }) },
    )
    expect(likeBeforeSecond.status).toBe(200)
    expect(await likeBeforeSecond.json()).toEqual({ downloadCount: 1, likeCount: 1, liked: true })

    // Download on a second platform after liking: count increases to 2 and liked stays true.
    const likeDl2 = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemLike.id}/download?platform=windows`, {
        method: 'POST',
        token: otherToken,
        headers: { 'x-real-ip': '198.51.100.207' },
      }),
      { params: Promise.resolve({ id: itemLike.id }) },
    )
    expect(likeDl2.status).toBe(200)
    expect(await likeDl2.json()).toEqual({ downloadCount: 2, likeCount: 1, liked: true })

    // Re-sending liked: true is idempotent and does not mark the second row.
    const likeAgain = await likeItem(
      makeRequest(`http://localhost/api/market/items/${itemLike.id}/like`, {
        method: 'PUT',
        token: otherToken,
        body: JSON.stringify({ liked: true }),
      }),
      { params: Promise.resolve({ id: itemLike.id }) },
    )
    expect(likeAgain.status).toBe(200)
    expect(await likeAgain.json()).toEqual({ downloadCount: 2, likeCount: 1, liked: true })
    expect(
      await prisma.marketDownload.count({
        where: { itemId: itemLike.id, userId: other.id, likedAt: { not: null } },
      }),
    ).toBe(1)

    // Unlike clears likedAt on all rows and decrements likeCount by 1.
    const unlikeMulti = await likeItem(
      makeRequest(`http://localhost/api/market/items/${itemLike.id}/like`, {
        method: 'PUT',
        token: otherToken,
        body: JSON.stringify({ liked: false }),
      }),
      { params: Promise.resolve({ id: itemLike.id }) },
    )
    expect(unlikeMulti.status).toBe(200)
    expect(await unlikeMulti.json()).toEqual({ downloadCount: 2, likeCount: 0, liked: false })
    expect(
      await prisma.marketDownload.count({
        where: { itemId: itemLike.id, userId: other.id, likedAt: { not: null } },
      }),
    ).toBe(0)

    // Re-liking sets likedAt on exactly one row (the oldest: macos) and bumps likeCount to 1.
    const relikeMulti = await likeItem(
      makeRequest(`http://localhost/api/market/items/${itemLike.id}/like`, {
        method: 'PUT',
        token: otherToken,
        body: JSON.stringify({ liked: true }),
      }),
      { params: Promise.resolve({ id: itemLike.id }) },
    )
    expect(relikeMulti.status).toBe(200)
    expect(await relikeMulti.json()).toEqual({ downloadCount: 2, likeCount: 1, liked: true })
    const likedRowsAfterRelike = await prisma.marketDownload.findMany({
      where: { itemId: itemLike.id, userId: other.id, likedAt: { not: null } },
    })
    expect(likedRowsAfterRelike).toHaveLength(1)
    expect(likedRowsAfterRelike[0].actorKey).toBe(`u:${other.id}:macos`)

    // Even if more than one row carries likedAt, unlike clears all of them and decrements likeCount by 1.
    await prisma.marketDownload.update({
      where: { itemId_actorKey: { itemId: itemLike.id, actorKey: `u:${other.id}:windows` } },
      data: { likedAt: new Date() },
    })
    const clearAllUnlike = await likeItem(
      makeRequest(`http://localhost/api/market/items/${itemLike.id}/like`, {
        method: 'PUT',
        token: otherToken,
        body: JSON.stringify({ liked: false }),
      }),
      { params: Promise.resolve({ id: itemLike.id }) },
    )
    expect(clearAllUnlike.status).toBe(200)
    expect(await clearAllUnlike.json()).toEqual({ downloadCount: 2, likeCount: 0, liked: false })
    expect(
      await prisma.marketDownload.count({
        where: { itemId: itemLike.id, userId: other.id, likedAt: { not: null } },
      }),
    ).toBe(0)

    // Restore liked state on itemLike so GET /marks verifies liked=true across multiple rows.
    const restoreLike = await likeItem(
      makeRequest(`http://localhost/api/market/items/${itemLike.id}/like`, {
        method: 'PUT',
        token: otherToken,
        body: JSON.stringify({ liked: true }),
      }),
      { params: Promise.resolve({ id: itemLike.id }) },
    )
    expect(restoreLike.status).toBe(200)
    expect(await restoreLike.json()).toEqual({ downloadCount: 2, likeCount: 1, liked: true })

    // 7. Marks without duplicates, newest first by latest download per item, liked = any row liked.
    const olderDl = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemMarksOlder.id}/download?platform=macos`, {
        method: 'POST',
        token: otherToken,
        headers: { 'x-real-ip': '198.51.100.207' },
      }),
      { params: Promise.resolve({ id: itemMarksOlder.id }) },
    )
    expect(olderDl.status).toBe(200)

    // Download itemLike on linux so itemLike has the newest download timestamp overall.
    const likeDl3 = await downloadItem(
      makeRequest(`http://localhost/api/market/items/${itemLike.id}/download?platform=linux`, {
        method: 'POST',
        token: otherToken,
        headers: { 'x-real-ip': '198.51.100.207' },
      }),
      { params: Promise.resolve({ id: itemLike.id }) },
    )
    expect(await likeDl3.json()).toEqual({ downloadCount: 3, likeCount: 1, liked: true })

    setAuth(otherToken)
    const marksRes = await listMarks()
    expect(marksRes.status).toBe(200)
    const marksBody = (await marksRes.json()) as { items: Array<{ id: string; liked: boolean }> }
    // Every downloaded item appears exactly once even though other has up to 5 rows per item.
    const markIds = marksBody.items.map((entry) => entry.id)
    expect(new Set(markIds).size).toBe(markIds.length)
    expect(marksBody.items).toHaveLength(allItemIds.length)
    expect(marksBody.items[0]).toEqual({ id: itemLike.id, liked: true })
    expect(marksBody.items[1]).toEqual({ id: itemMarksOlder.id, liked: false })

    // 8. Final invariant: downloadCount = row count, likeCount = liked row count on every item.
    await assertCounterRowInvariant(allItemIds)
  })

  it('publishes every theme and keyboard to CDN, updates file on PATCH, and keeps hidden PATCH private', async () => {
    const createRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '墨雾主题',
          description: '原始介绍',
          content: sampleTheme('cdn1'),
        }),
      }),
    )
    expect(createRes.status).toBe(201)
    const { item } = await createRes.json()
    expect(item.fileUrl).toMatch(/^https:\/\/dl\.keytao\.rea\.ink\/market\/themes\/[0-9a-f-]{36}\.json$/)
    expect(privateBucket.objects.size).toBe(1)
    expect(cdnBucket.objects.size).toBe(1)

    // CDN serves exact bytes with exact contentHash & contentBytes, JSON content-type, nosniff, 1h cache.
    const cdnRes = await fetch(item.fileUrl)
    expect(cdnRes.status).toBe(200)
    expect(cdnRes.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
    expect(cdnRes.headers.get('Cache-Control')).toBe('public, max-age=3600, s-maxage=3600')
    expect(cdnRes.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(cdnRes.headers.get('Content-Disposition')).toBeNull()
    const cdnText = await cdnRes.text()
    expect(Buffer.byteLength(cdnText, 'utf8')).toBe(item.contentBytes)
    expect(createHash('sha256').update(cdnText, 'utf8').digest('hex')).toBe(item.contentHash)

    // PATCH changes name -> creates a new CDN file and detaches the old market_files row.
    const oldFileUrl = item.fileUrl
    const patchRes = await patchItem(
      makeRequest(`http://localhost/api/market/items/${item.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ name: '墨雾主题改名' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(patchRes.status).toBe(200)
    const patched = (await patchRes.json()).item
    expect(patched.fileUrl).not.toBe(oldFileUrl)
    expect(patched.fileUrl).toMatch(/^https:\/\/dl\.keytao\.rea\.ink\/market\/themes\/[0-9a-f-]{36}\.json$/)

    // Old file row is now unlinked (itemId=null, userId=null) so GC will remove it once aged.
    const unlinkedFiles = await prisma.marketFile.findMany({ where: { itemId: null } })
    expect(unlinkedFiles).toHaveLength(1)
    expect(unlinkedFiles[0].userId).toBeNull()

    // PATCH with `source` on a theme is rejected with 400 invalid.
    const badSourcePatch = await patchItem(
      makeRequest(`http://localhost/api/market/items/${item.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ source: 'https://github.com/example/theme' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(badSourcePatch.status).toBe(400)
    expect((await badSourcePatch.json()).code).toBe('invalid')

    // Admin hide unpublishes to private bucket and omits fileUrl.
    const hideRes = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: '暂且隐藏' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(hideRes.status).toBe(200)
    const hiddenItem = (await hideRes.json()).item
    expect(hiddenItem.status).toBe('HIDDEN')
    expect(hiddenItem.fileUrl).toBeUndefined()
    expect(hiddenItem.downloadUrl).toMatch(/^https:\/\/files\.keytao\.rea\.ink\/d\//)
    expect((await fetch(patched.fileUrl)).status).toBe(404)

    // Owner PATCH while HIDDEN keeps the new file in BUCKET only (never published to CDN).
    const hiddenPatchRes = await patchItem(
      makeRequest(`http://localhost/api/market/items/${item.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ name: '隐藏态改名' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(hiddenPatchRes.status).toBe(200)
    const hiddenPatched = (await hiddenPatchRes.json()).item
    expect(hiddenPatched.status).toBe('HIDDEN')
    expect(hiddenPatched.fileUrl).toBeUndefined()
    const activeHiddenFile = await prisma.marketFile.findUniqueOrThrow({ where: { itemId: item.id } })
    expect(privateBucket.objects.has(activeHiddenFile.storageKey)).toBe(true)
    expect(cdnBucket.objects.has(activeHiddenFile.storageKey)).toBe(false)

    // Admin show publishes the hidden-patched file from BUCKET to CDN and restores fileUrl.
    const showRes = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'show' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(showRes.status).toBe(200)
    const restored = (await showRes.json()).item
    expect(restored.status).toBe('PUBLISHED')
    expect(restored.fileUrl).toBe(`https://dl.keytao.rea.ink/${activeHiddenFile.storageKey}`)
    expect(cdnBucket.objects.has(activeHiddenFile.storageKey)).toBe(true)
    expect(privateBucket.objects.has(activeHiddenFile.storageKey)).toBe(true)
  })

  it('supports full scheme lifecycle: packages, upload, publish, CDN ZIP headers, PATCH source, admin fields & faults', async () => {
    // Reject > 30 MiB with 413 too_large
    const tooLargeRes = await postPackage(
      makeRequest('http://localhost/api/market/packages', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          size: MARKET_SCHEME_MAX_PACKAGE_BYTES + 1,
          sha256: 'a'.repeat(64),
        }),
      }),
    )
    expect(tooLargeRes.status).toBe(413)
    expect((await tooLargeRes.json()).code).toBe('too_large')

    // Un-uploaded packageId is refused with 400 invalid; another user's packageId is refused with 404 not_found.
    const unuploadedPkgRes = await postPackage(
      makeRequest('http://localhost/api/market/packages', {
        method: 'POST',
        token: otherToken,
        body: JSON.stringify({ size: 42, sha256: 'e'.repeat(64) }),
      }),
    )
    expect(unuploadedPkgRes.status).toBe(201)
    const { packageId: unuploadedPkgId } = await unuploadedPkgRes.json()
    const unuploadedShare = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: otherToken,
        body: JSON.stringify({
          kind: 'scheme',
          name: '未上传文件方案',
          source: '本地',
          packageId: unuploadedPkgId,
          content: sampleSchemeInfo('noupload'),
        }),
      }),
    )
    expect(unuploadedShare.status).toBe(400)
    expect((await unuploadedShare.json()).code).toBe('invalid')

    const stolenShare = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'scheme',
          name: '盗用他人包',
          source: '本地',
          packageId: unuploadedPkgId,
          content: sampleSchemeInfo('stolen'),
        }),
      }),
    )
    expect(stolenShare.status).toBe(404)
    expect((await stolenShare.json()).code).toBe('not_found')

    // MarketFile timestamps are stored in UTC even when PostgreSQL timezone is Asia/Shanghai.
    const storedUnuploaded = await prisma.marketFile.findUniqueOrThrow({
      where: { id: unuploadedPkgId },
    })
    expect(Math.abs(Date.now() - storedUnuploaded.createAt.getTime())).toBeLessThan(5 * 60 * 1000)

    // Upload ZIP via POST /packages + PUT uploadUrl
    const pkg = await uploadSchemePackage(ownerToken, 'PK\x03\x04wubi86-zip-bytes')

    // POST /items for scheme
    const infoJson = sampleSchemeInfo('86', { hasScripts: true })
    const shareRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'scheme',
          name: '五笔 86 大词库',
          description: '补全常用词与地名',
          source: 'https://github.com/linjiansong/wubi86-plus',
          packageId: pkg.packageId,
          content: infoJson,
        }),
      }),
    )
    expect(shareRes.status).toBe(201)
    const { item } = await shareRes.json()
    expect(item.kind).toBe('scheme')
    expect(item.formatVersion).toBe(1)
    expect(item.contentHash).toBe(pkg.sha256)
    expect(item.contentBytes).toBe(pkg.size)
    expect(item.source).toBe('https://github.com/linjiansong/wubi86-plus')
    expect(item.scheme).toEqual({
      version: '3.2',
      author: '林间松',
      schemaCount: 1,
      entryCount: 124000,
      hasScripts: true,
    })
    expect(item.fileUrl).toMatch(/^https:\/\/dl\.keytao\.rea\.ink\/market\/schemes\/[0-9a-f-]{36}\.zip$/)

    // ZIP moved to CDN and served as attachment with harmless UUID filename, nosniff, 1h cache.
    const zipCdnRes = await fetch(item.fileUrl)
    expect(zipCdnRes.status).toBe(200)
    expect(zipCdnRes.headers.get('Content-Type')).toBe('application/zip')
    expect(zipCdnRes.headers.get('Cache-Control')).toBe('public, max-age=3600, s-maxage=3600')
    expect(zipCdnRes.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(zipCdnRes.headers.get('Content-Disposition')).toMatch(
      /^attachment; filename="[0-9a-f-]{36}\.zip"; filename\*=UTF-8''[0-9a-f-]{36}\.zip$/,
    )
    expect(Buffer.from(await zipCdnRes.arrayBuffer())).toEqual(pkg.bytes)

    // GET /items/{id}/content returns the information JSON (not the ZIP).
    const contentRes = await getContent(
      makeRequest(`http://localhost/api/market/items/${item.id}/content`),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(contentRes.status).toBe(200)
    expect(await contentRes.json()).toEqual(JSON.parse(infoJson))

    // Idempotent retry with same packageId returns 200 with existing item.
    const retryRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'scheme',
          name: '五笔 86 大词库',
          description: '补全常用词与地名',
          source: 'https://github.com/linjiansong/wubi86-plus',
          packageId: pkg.packageId,
          content: infoJson,
        }),
      }),
    )
    expect(retryRes.status).toBe(200)
    expect((await retryRes.json()).item.id).toBe(item.id)

    // PATCH updates source of scheme without replacing ZIP; invalid or blocked source is rejected.
    const emptySourcePatch = await patchItem(
      makeRequest(`http://localhost/api/market/items/${item.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ source: '   ' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(emptySourcePatch.status).toBe(400)
    expect((await emptySourcePatch.json()).code).toBe('invalid')

    const blockedSourcePatch = await patchItem(
      makeRequest(`http://localhost/api/market/items/${item.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ source: 'https://example.com/法轮功' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(blockedSourcePatch.status).toBe(422)
    expect((await blockedSourcePatch.json()).code).toBe('text_rejected')

    const patchSchemeRes = await patchItem(
      makeRequest(`http://localhost/api/market/items/${item.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ source: '原作者：林间松' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(patchSchemeRes.status).toBe(200)
    const patchedScheme = (await patchSchemeRes.json()).item
    expect(patchedScheme.source).toBe('原作者：林间松')
    expect(patchedScheme.fileUrl).toBe(item.fileUrl)

    // Admin list shows scheme kind, source, script mark, size, and downloadUrl.
    const adminListRes = await adminList(
      makeRequest('http://localhost/api/admin/market?filter=all', { token: adminToken }),
    )
    expect(adminListRes.status).toBe(200)
    const adminItems = (await adminListRes.json()).items
    expect(adminItems).toHaveLength(1)
    expect(adminItems[0]).toMatchObject({
      id: item.id,
      kind: 'scheme',
      source: '原作者：林间松',
      contentBytes: pkg.size,
      fileUrl: item.fileUrl,
      downloadUrl: item.fileUrl,
      scheme: expect.objectContaining({ hasScripts: true }),
    })

    // Storage failure during admin hide -> DB is hidden at once, returns 503 unavailable,
    // and retrying hide on the already-hidden item moves the file out of CDN!
    const schemeFileBeforeHide = await prisma.marketFile.findUniqueOrThrow({
      where: { itemId: item.id },
    })
    storageFault = (url) =>
      url.pathname.startsWith('/internal/unpublish/') ? new Response('boom', { status: 502 }) : null
    const failedHide = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: '侵权下架' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(failedHide.status).toBe(503)
    expect((await failedHide.json()).code).toBe('unavailable')
    expect((await prisma.marketItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe(
      'HIDDEN',
    )
    expect(cdnBucket.objects.has(schemeFileBeforeHide.storageKey)).toBe(true)

    // Clear fault -> retry hide on already-hidden item moves the file out of CDN and succeeds!
    storageFault = null
    const okHide = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: '侵权下架' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(okHide.status).toBe(200)
    const hiddenScheme = (await okHide.json()).item
    expect(hiddenScheme.status).toBe('HIDDEN')
    expect(hiddenScheme.fileUrl).toBeUndefined()
    expect(hiddenScheme.downloadUrl).toMatch(/^https:\/\/files\.keytao\.rea\.ink\/d\//)
    expect(cdnBucket.objects.has(schemeFileBeforeHide.storageKey)).toBe(false)
    expect(privateBucket.objects.has(schemeFileBeforeHide.storageKey)).toBe(true)
    // Admin can still download the hidden scheme ZIP from private bucket via downloadUrl!
    const privateDl = await fetch(hiddenScheme.downloadUrl)
    expect(privateDl.status).toBe(200)
    expect(Buffer.from(await privateDl.arrayBuffer())).toEqual(pkg.bytes)
  })

  it('handles concurrent same-packageId, 10-scheme cap, and 3-open-uploads cap safely', async () => {
    // 1. Concurrent POST /packages at 2 open uploads -> only 1 succeeds, 1 gets 409 limit_reached.
    for (let i = 0; i < MARKET_SCHEME_OPEN_UPLOAD_LIMIT - 1; i++) {
      const r = await postPackage(
        makeRequest('http://localhost/api/market/packages', {
          method: 'POST',
          token: otherToken,
          body: JSON.stringify({ size: 10 + i, sha256: `${i}`.repeat(64) }),
        }),
      )
      expect(r.status).toBe(201)
    }
    const [pkgA, pkgB] = await Promise.all([
      postPackage(
        makeRequest('http://localhost/api/market/packages', {
          method: 'POST',
          token: otherToken,
          body: JSON.stringify({ size: 100, sha256: 'c'.repeat(64) }),
        }),
      ),
      postPackage(
        makeRequest('http://localhost/api/market/packages', {
          method: 'POST',
          token: otherToken,
          body: JSON.stringify({ size: 101, sha256: 'd'.repeat(64) }),
        }),
      ),
    ])
    expect([pkgA.status, pkgB.status].sort()).toEqual([201, 409])

    // 2. Concurrent POST /items with the SAME packageId -> one 201, one 200, single item created.
    const samePkg = await uploadSchemePackage(ownerToken, 'same-pkg-concurrent-zip')
    const shareSameBody = JSON.stringify({
      kind: 'scheme',
      name: '并发同包测试',
      source: 'https://github.com/example/same',
      packageId: samePkg.packageId,
      content: sampleSchemeInfo('same'),
    })
    const [r1, r2] = await Promise.all([
      postItem(
        makeRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: shareSameBody,
        }),
      ),
      postItem(
        makeRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: shareSameBody,
        }),
      ),
    ])
    expect([r1.status, r2.status].sort()).toEqual([200, 201])
    const [b1, b2] = await Promise.all([r1.json(), r2.json()])
    expect(b1.item.id).toBe(b2.item.id)

    // 3. Concurrent POST /items at 9 published schemes -> one 201 (#10), one 409 limit_reached,
    //    and the rejected one's published CDN file stays unlinked for garbage collection.
    for (let i = 1; i < MARKET_SCHEME_LIMIT - 1; i++) {
      const p = await uploadSchemePackage(ownerToken, `scheme-seed-${i}`)
      const res = await postItem(
        makeRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: JSON.stringify({
            kind: 'scheme',
            name: `方案 ${i}`,
            source: '本地整理',
            packageId: p.packageId,
            content: sampleSchemeInfo(`s${i}`),
          }),
        }),
      )
      expect(res.status).toBe(201)
    }
    // Reset hourly upload rate bucket so the two concurrent requests aren't rate-limited.
    await prisma.rateLimitBucket.deleteMany({ where: { key: `market:upload:user:${owner.id}` } })

    const racePkg1 = await uploadSchemePackage(ownerToken, 'scheme-race-10a')
    const racePkg2 = await uploadSchemePackage(ownerToken, 'scheme-race-10b')
    const [race1, race2] = await Promise.all([
      postItem(
        makeRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: JSON.stringify({
            kind: 'scheme',
            name: '方案 10A',
            source: '本地整理',
            packageId: racePkg1.packageId,
            content: sampleSchemeInfo('r10a'),
          }),
        }),
      ),
      postItem(
        makeRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: JSON.stringify({
            kind: 'scheme',
            name: '方案 10B',
            source: '本地整理',
            packageId: racePkg2.packageId,
            content: sampleSchemeInfo('r10b'),
          }),
        }),
      ),
    ])
    expect([race1.status, race2.status].sort()).toEqual([201, 409])
    expect(
      await prisma.marketItem.count({
        where: { userId: owner.id, kind: 'scheme', status: 'PUBLISHED' },
      }),
    ).toBe(MARKET_SCHEME_LIMIT)

    // The rejected request rolled back and immediately pulled its file off public CDN back to BUCKET.
    const orphanRows = await prisma.marketFile.findMany({
      where: { userId: owner.id, itemId: null },
    })
    expect(orphanRows).toHaveLength(1)
    expect(cdnBucket.objects.has(orphanRows[0].storageKey)).toBe(false)
    expect(privateBucket.objects.has(orphanRows[0].storageKey)).toBe(true)

    // Once aged past PACKAGE_UPLOAD_RETENTION_MS, garbage collection removes it from storage and DB.
    await prisma.marketFile.update({
      where: { id: orphanRows[0].id },
      data: { createAt: new Date(Date.now() - PACKAGE_UPLOAD_RETENTION_MS - 5_000) },
    })
    await collectMarketFileGarbage()
    expect(cdnBucket.objects.has(orphanRows[0].storageKey)).toBe(false)
    expect(privateBucket.objects.has(orphanRows[0].storageKey)).toBe(false)
    expect(await prisma.marketFile.findUnique({ where: { id: orphanRows[0].id } })).toBeNull()
  })

  it('refuses aged packages before GC window, caps GC at 5 rows across all users, and leaves scheme_packages untouched', async () => {
    // 1. Package row at or past MARKET_PACKAGE_LINK_MAX_AGE_MS (600s) is refused by POST /items.
    const agedPkg = await uploadSchemePackage(ownerToken, 'aged-package-zip')
    await prisma.marketFile.update({
      where: { id: agedPkg.packageId },
      data: { createAt: new Date(Date.now() - MARKET_PACKAGE_LINK_MAX_AGE_MS - 2_000) },
    })
    const agedRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'scheme',
          name: '过期方案',
          source: '本地',
          packageId: agedPkg.packageId,
          content: sampleSchemeInfo('aged'),
        }),
      }),
    )
    expect(agedRes.status).toBe(400)
    expect((await agedRes.json()).code).toBe('invalid')

    // 2. Seed a user cloud scheme_package (must stay untouched by market GC!).
    const cloudKey = `scheme-packages/${owner.id}/12345678-1234-1234-1234-123456789abc.zip`
    const cloudBytes = Buffer.from('user-cloud-backup')
    const cloudSha = createHash('sha256').update(cloudBytes).digest('hex')
    await privateBucket.put(cloudKey, new Response(cloudBytes).body!, {
      sha256: cloudSha,
      httpMetadata: { contentType: 'application/zip' },
    })
    const cloudRow = await prisma.schemePackage.create({
      data: {
        userId: owner.id,
        schemeKey: 'my_cloud',
        name: '云端方案',
        size: cloudBytes.byteLength,
        sha256: cloudSha,
        storageKey: cloudKey,
        status: 'READY',
        createAt: new Date(Date.now() - PACKAGE_UPLOAD_RETENTION_MS * 10),
      },
    })

    // 3. Seed 7 expired unlinked market_files across owner + other; GC deletes at most 5 per call.
    const expiredIds: string[] = []
    for (let i = 0; i < 7; i++) {
      const uid = i % 2 === 0 ? owner.id : other.id
      const key = `market/schemes/00000000-0000-0000-0000-00000000000${i}.zip`
      const b = Buffer.from(`garbage-${i}`)
      const sha = createHash('sha256').update(b).digest('hex')
      await cdnBucket.put(key, new Response(b).body!, {
        sha256: sha,
        httpMetadata: { contentType: 'application/zip' },
      })
      const row = await prisma.marketFile.create({
        data: {
          id: `gc_row_${i}`,
          userId: uid,
          itemId: null,
          size: b.byteLength,
          sha256: sha,
          storageKey: key,
          createAt: new Date(Date.now() - PACKAGE_UPLOAD_RETENTION_MS - (10 - i) * 1000),
        },
      })
      expiredIds.push(row.id)
    }

    // If deleteObject fails, row is NOT deleted and GC does not throw.
    storageFault = (url) =>
      url.pathname.startsWith('/internal/delete/') ? new Response('err', { status: 502 }) : null
    await expect(collectMarketFileGarbage()).resolves.toBeUndefined()
    expect(await prisma.marketFile.count({ where: { id: { in: expiredIds } } })).toBe(7)

    // Clear fault: first call deletes 5 rows, second call deletes the remaining 2.
    storageFault = null
    await collectMarketFileGarbage()
    expect(await prisma.marketFile.count({ where: { id: { in: expiredIds } } })).toBe(2)
    await collectMarketFileGarbage()
    expect(await prisma.marketFile.count({ where: { id: { in: expiredIds } } })).toBe(0)

    // User's cloud scheme_package is completely untouched.
    expect(await prisma.schemePackage.findUnique({ where: { id: cloudRow.id } })).not.toBeNull()
    expect(privateBucket.objects.has(cloudKey)).toBe(true)

    // 4. Withdrawal (DELETE) detaches file and triggers GC on aged items.
    const delRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({ kind: 'theme', name: '待撤回主题', content: sampleTheme('delgc') }),
      }),
    )
    expect(delRes.status).toBe(201)
    const delItem = (await delRes.json()).item
    const delFile = await prisma.marketFile.findUniqueOrThrow({ where: { itemId: delItem.id } })
    await prisma.marketFile.update({
      where: { id: delFile.id },
      data: { createAt: new Date(Date.now() - PACKAGE_UPLOAD_RETENTION_MS - 5_000) },
    })
    const withdrawRes = await deleteItem(
      makeRequest(`http://localhost/api/market/items/${delItem.id}`, {
        method: 'DELETE',
        token: ownerToken,
      }),
      { params: Promise.resolve({ id: delItem.id }) },
    )
    expect(withdrawRes.status).toBe(204)
    expect(cdnBucket.objects.has(delFile.storageKey)).toBe(false)
    expect(await prisma.marketFile.findUnique({ where: { id: delFile.id } })).toBeNull()
  })

  it('preserves full backward compatibility for released Apps (4.0.0-alpha.2 to alpha.4)', async () => {
    // Seed one theme, one keyboard, and one scheme owned by owner.
    const themeRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '旧版兼容主题',
          description: '主题说明',
          content: sampleTheme('compat'),
        }),
      }),
    )
    expect(themeRes.status).toBe(201)
    const theme = (await themeRes.json()).item

    const kbRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'keyboard',
          name: '旧版兼容键盘',
          description: '键盘说明',
          content: sampleKeyboard('compat'),
        }),
      }),
    )
    expect(kbRes.status).toBe(201)
    const kb = (await kbRes.json()).item

    const pkg = await uploadSchemePackage(ownerToken, 'compat-scheme-zip')
    const schemeRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'scheme',
          name: '新版本方案',
          source: 'https://github.com/example/compat',
          packageId: pkg.packageId,
          content: sampleSchemeInfo('compat'),
        }),
      }),
    )
    expect(schemeRes.status).toBe(201)
    const scheme = (await schemeRes.json()).item

    // 1. GET /items without kind NEVER contains scheme.
    const allLegacyRes = await listItems(makeRequest('http://localhost/api/market/items'))
    expect(allLegacyRes.status).toBe(200)
    const allLegacy = await allLegacyRes.json()
    expect(allLegacy.items.map((i: { kind: string }) => i.kind).sort()).toEqual([
      'keyboard',
      'theme',
    ])
    for (const entry of allLegacy.items) {
      expect(['theme', 'keyboard']).toContain(entry.kind)
      expect(entry).toHaveProperty('id')
      expect(entry).toHaveProperty('name')
      expect(entry).toHaveProperty('description')
      expect(entry).toHaveProperty('author.id')
      expect(entry).toHaveProperty('author.name')
      expect(entry).toHaveProperty('formatVersion')
      expect(entry).toHaveProperty('contentHash')
      expect(entry).toHaveProperty('contentBytes')
      expect(entry).toHaveProperty('downloadCount')
      expect(entry).toHaveProperty('likeCount')
      expect(entry).toHaveProperty('publishedAt')
      expect(entry).not.toHaveProperty('source')
      expect(entry).not.toHaveProperty('scheme')
    }

    // 2. GET /items?kind=theme and ?kind=keyboard return only their own kind with every legacy field.
    const onlyThemes = await (
      await listItems(makeRequest('http://localhost/api/market/items?kind=theme'))
    ).json()
    expect(onlyThemes.items).toHaveLength(1)
    expect(onlyThemes.items[0].id).toBe(theme.id)

    const onlyKbs = await (
      await listItems(makeRequest('http://localhost/api/market/items?kind=keyboard'))
    ).json()
    expect(onlyKbs.items).toHaveLength(1)
    expect(onlyKbs.items[0].id).toBe(kb.id)

    const onlySchemes = await (
      await listItems(makeRequest('http://localhost/api/market/items?kind=scheme'))
    ).json()
    expect(onlySchemes.items).toHaveLength(1)
    expect(onlySchemes.items[0].id).toBe(scheme.id)

    // 3. GET /items/{id}/content for theme & keyboard works identically for released Apps.
    const themeContentRes = await getContent(
      makeRequest(`http://localhost/api/market/items/${theme.id}/content`),
      { params: Promise.resolve({ id: theme.id }) },
    )
    expect(themeContentRes.status).toBe(200)
    expect(themeContentRes.headers.get('etag')).toBe(`"${theme.contentHash}"`)
    expect(JSON.parse(await themeContentRes.text()).meta.name).toBe('旧版兼容主题')

    // 4. GET /mine without ?schemes=1 NEVER contains scheme; GET /mine?schemes=1 includes it.
    const legacyMineRes = await listMine(
      makeRequest('http://localhost/api/market/mine', { token: ownerToken }),
    )
    expect(legacyMineRes.status).toBe(200)
    const legacyMine = await legacyMineRes.json()
    expect(legacyMine.items.map((i: { kind: string }) => i.kind).sort()).toEqual([
      'keyboard',
      'theme',
    ])
    expect(legacyMine.limit).toBe(MARKET_ITEM_LIMIT)

    const fullMineRes = await listMine(
      makeRequest('http://localhost/api/market/mine?schemes=1', { token: ownerToken }),
    )
    expect(fullMineRes.status).toBe(200)
    const fullMine = await fullMineRes.json()
    expect(fullMine.items.map((i: { kind: string }) => i.kind).sort()).toEqual([
      'keyboard',
      'scheme',
      'theme',
    ])
  })

  it('returns 503 unavailable on sharing when file store is unconfigured while reads keep working', async () => {
    // Seed one item while storage is configured.
    const seededRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({ kind: 'theme', name: '已有主题', content: sampleTheme('unconf') }),
      }),
    )
    expect(seededRes.status).toBe(201)
    const seeded = (await seededRes.json()).item

    // Unconfigure object storage.
    vi.stubEnv('FILES_SIGNING_SECRET', '')

    // Sharing fails with 503 unavailable and a clear Chinese message.
    const pkgFail = await postPackage(
      makeRequest('http://localhost/api/market/packages', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({ size: 100, sha256: 'a'.repeat(64) }),
      }),
    )
    expect(pkgFail.status).toBe(503)
    const pkgFailBody = await pkgFail.json()
    expect(pkgFailBody.code).toBe('unavailable')
    expect(pkgFailBody.error).toMatch(/[\u4e00-\u9fff]/)

    const itemFail = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({ kind: 'theme', name: '无法分享', content: sampleTheme('unconf2') }),
      }),
    )
    expect(itemFail.status).toBe(503)
    const itemFailBody = await itemFail.json()
    expect(itemFailBody.code).toBe('unavailable')
    expect(itemFailBody.error).toMatch(/[\u4e00-\u9fff]/)

    const patchFail = await patchItem(
      makeRequest(`http://localhost/api/market/items/${seeded.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ name: '改名需要新文件' }),
      }),
      { params: Promise.resolve({ id: seeded.id }) },
    )
    expect(patchFail.status).toBe(503)
    expect((await patchFail.json()).code).toBe('unavailable')

    // Reads continue working normally!
    expect((await listItems(makeRequest('http://localhost/api/market/items'))).status).toBe(200)
    expect(
      (
        await getItem(makeRequest(`http://localhost/api/market/items/${seeded.id}`), {
          params: Promise.resolve({ id: seeded.id }),
        })
      ).status,
    ).toBe(200)
    expect(
      (
        await getContent(makeRequest(`http://localhost/api/market/items/${seeded.id}/content`), {
          params: Promise.resolve({ id: seeded.id }),
        })
      ).status,
    ).toBe(200)
    expect(
      (await listMine(makeRequest('http://localhost/api/market/mine', { token: ownerToken })))
        .status,
    ).toBe(200)
    setAuth(ownerToken)
    expect((await listMarks()).status).toBe(200)
  })
})
