import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signToken } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { createTestUser } from '@/lib/test/helpers'
import { MARKET_ITEM_LIMIT } from '@/lib/services/market'
import { stripPngToAllowedChunks } from '@/lib/services/marketPictures'
import {
  collectMarketFileGarbage,
  MARKET_SCHEME_LIMIT,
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
  getHeaders: null as null | (() => Headers),
}))

vi.mock('next/headers', () => ({
  headers: async () => (mockHeaders.getHeaders ? mockHeaders.getHeaders() : mockHeaders.current),
}))

const authStorage = new AsyncLocalStorage<Headers>()
mockHeaders.getHeaders = () => authStorage.getStore() ?? mockHeaders.current

import { POST as postItem } from '@/app/api/market/items/route'
import { DELETE as deleteItem, PATCH as patchItem } from '@/app/api/market/items/[id]/route'
import { POST as reportItem } from '@/app/api/market/items/[id]/report/route'
import { POST as postPackage } from '@/app/api/market/packages/route'
import { POST as postPicture } from '@/app/api/market/pictures/route'
import { GET as listAdminMarket } from '@/app/api/admin/market/route'
import { POST as adminModerate } from '@/app/api/admin/market/[id]/route'

const TEST_FILES_SECRET = 'repair-proof-market-files-secret'

interface StoredObject {
  bytes: Uint8Array
  sha256: string
  sha256Buf: ArrayBuffer
  contentType: string
}

class InMemoryR2Bucket implements R2BucketBinding {
  readonly objects = new Map<string, StoredObject>()
  onBeforePut: ((key: string) => Promise<void> | void) | null = null
  onAfterPut: ((key: string) => Promise<void> | void) | null = null
  onBeforeDelete: ((key: string) => Promise<void> | void) | null = null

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
    if (this.onBeforePut) {
      await this.onBeforePut(key)
    }
    const sha256Buf = digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength)
    this.objects.set(key, {
      bytes: buf,
      sha256: actualSha256,
      sha256Buf,
      contentType: options.httpMetadata.contentType,
    })
    if (this.onAfterPut) {
      await this.onAfterPut(key)
    }
    return { size: buf.byteLength, checksums: { sha256: sha256Buf.slice(0) } }
  }

  async delete(key: string): Promise<void> {
    if (this.onBeforeDelete) {
      await this.onBeforeDelete(key)
    }
    this.objects.delete(key)
  }
}

function makeDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function setAuth(token: string | null) {
  mockHeaders.current = new Headers()
  if (token) {
    mockHeaders.current.set('authorization', `Bearer ${token}`)
  }
}

function runWithAuth<T>(token: string | null, fn: () => Promise<T>): Promise<T> {
  const h = new Headers()
  if (token) {
    h.set('authorization', `Bearer ${token}`)
  }
  return authStorage.run(h, fn)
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

function sampleTheme(tag: string, picIds: string[] = []) {
  return JSON.stringify({
    version: 3,
    meta: { id: `my.theme-${tag}`, name: `Local ${tag}` },
    light: {
      pc: { panel: { background: '#FFFFFF', backgroundImage: picIds[0] ?? 'ink-mist' } },
      mobile: { keyboard: { backgroundImage: picIds[1] ?? '' } },
    },
  })
}

function makePictureRequest(
  bytes: Buffer,
  contentType: 'image/jpeg' | 'image/png',
  token: string,
): NextRequest {
  setAuth(token)
  return new NextRequest('http://localhost/api/market/pictures', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': contentType,
    },
    body: new Uint8Array(bytes),
  })
}

function sampleKeyboard(tag: string) {
  return JSON.stringify({
    version: 2,
    meta: { id: `my.kb-${tag}`, name: `Local KB ${tag}` },
    rows: [[{ label: 'a', value: 'a', hint: tag }]],
  })
}

function sampleSchemeInfo(tag: string) {
  return JSON.stringify({
    version: 1,
    schemas: [
      {
        id: `wubi_${tag}`,
        name: `五笔 ${tag}`,
        version: '3.2',
        authors: ['林间松'],
        description: `测试方案 ${tag}`,
        switches: [['中文', '西文']],
        pageSize: 5,
        reverseLookup: ['拼音'],
        dependencies: ['pinyin_simp'],
      },
    ],
    entryCount: 1000,
    hasScripts: false,
    files: [{ name: `wubi_${tag}.schema.yaml`, size: 1024 }],
    fileCount: 1,
    totalBytes: 1024,
  })
}

type FetchHook = (
  url: URL,
  req: Request,
  next: () => Promise<Response>,
) => Promise<Response>

describe('Market server review repair proofs (M1-M5)', () => {
  let owner: { id: number; name: string | null }
  let ownerToken: string
  let admin: { id: number; name: string | null }
  let adminToken: string
  let privateBucket: InMemoryR2Bucket
  let cdnBucket: InMemoryR2Bucket
  let fetchHook: FetchHook | null

  async function assertRules1And2() {
    const items = await prisma.marketItem.findMany({
      select: {
        id: true,
        status: true,
        file: { select: { id: true, storageKey: true } },
        pictures: { select: { id: true, storageKey: true, previewKey: true } },
      },
    })
    const expectedPublicKeys = new Set<string>()
    for (const item of items) {
      if (item.file) {
        const inCdn = cdnBucket.objects.has(item.file.storageKey)
        const inPrivate = privateBucket.objects.has(item.file.storageKey)
        if (item.status === 'PUBLISHED') {
          expect(inCdn, `PUBLISHED item ${item.id} file ${item.file.storageKey} must be in CDN`).toBe(
            true,
          )
          expect(
            inPrivate,
            `PUBLISHED item ${item.id} file ${item.file.storageKey} must keep master copy in private BUCKET`,
          ).toBe(true)
          expectedPublicKeys.add(item.file.storageKey)
        } else {
          expect(inCdn, `HIDDEN item ${item.id} file ${item.file.storageKey} must NOT be in CDN`).toBe(
            false,
          )
          expect(
            inPrivate,
            `HIDDEN item ${item.id} file ${item.file.storageKey} must be in private BUCKET`,
          ).toBe(true)
        }
      }
      for (const pic of item.pictures) {
        for (const key of [pic.storageKey, pic.previewKey]) {
          const inCdn = cdnBucket.objects.has(key)
          const inPrivate = privateBucket.objects.has(key)
          if (item.status === 'PUBLISHED') {
            expect(inCdn, `PUBLISHED item ${item.id} picture ${key} must be in CDN`).toBe(true)
            expect(
              inPrivate,
              `PUBLISHED item ${item.id} picture ${key} must keep master copy in private BUCKET`,
            ).toBe(true)
            expectedPublicKeys.add(key)
          } else {
            expect(inCdn, `HIDDEN item ${item.id} picture ${key} must NOT be in CDN`).toBe(false)
            expect(
              inPrivate,
              `HIDDEN item ${item.id} picture ${key} must be in private BUCKET`,
            ).toBe(true)
          }
        }
      }
    }
    // Rule 3: No linkable picture (itemId IS NULL and userId set) may be missing from private BUCKET.
    // Unused linkable pictures may still lie on CDN until they expire after 1 hour.
    const linkablePictures = await prisma.marketPicture.findMany({
      where: { itemId: null, userId: { not: null } },
      select: { id: true, storageKey: true, previewKey: true },
    })
    const allowedUnusedPictureKeys = new Set<string>()
    for (const pic of linkablePictures) {
      for (const key of [pic.storageKey, pic.previewKey]) {
        expect(
          privateBucket.objects.has(key),
          `Linkable picture ${pic.id} key ${key} must NOT be missing from private BUCKET`,
        ).toBe(true)
        allowedUnusedPictureKeys.add(key)
      }
    }
    // Rule 2: No file, hidden item asset, or deleted picture may be in CDN.
    for (const key of cdnBucket.objects.keys()) {
      expect(
        expectedPublicKeys.has(key) || allowedUnusedPictureKeys.has(key),
        `Orphaned or hidden file ${key} must NOT be in public CDN`,
      ).toBe(true)
    }
  }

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
    return {
      packageId: packageId as string,
      uploadUrl: uploadUrl as string,
      headers: headers as Record<string, string>,
      sha256,
      size: bytes.byteLength,
      bytes,
    }
  }

  beforeEach(async () => {
    privateBucket = new InMemoryR2Bucket()
    cdnBucket = new InMemoryR2Bucket()
    fetchHook = null
    vi.stubEnv('FILES_SIGNING_SECRET', TEST_FILES_SECRET)
    vi.stubEnv('FILES_BASE_URL', 'https://files.keytao.rea.ink')
    vi.stubEnv('CDN_PUBLIC_BASE_URL', 'https://dl.keytao.rea.ink')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const rawReq = input instanceof Request ? input : new Request(input, init)
        const url = new URL(rawReq.url)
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
        const dispatch = async () => {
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
          throw new Error(`Unexpected fetch: ${req.url}`)
        }
        if (fetchHook) {
          return await fetchHook(url, req, dispatch)
        }
        return await dispatch()
      }),
    )

    owner = await createTestUser({
      name: 'repair_owner',
      email: 'test_repair_owner@example.com',
    })
    ownerToken = await signToken({ id: owner.id, name: owner.name!, tv: 0 })

    admin = await createTestUser({
      name: 'repair_admin',
      email: 'test_repair_admin@example.com',
    })
    const role = await prisma.role.upsert({
      where: { value: 'R:MANAGER' },
      update: {},
      create: { name: '管理员', value: 'R:MANAGER' },
    })
    await prisma.user.update({
      where: { id: admin.id },
      data: { roles: { connect: { id: role.id } } },
    })
    adminToken = await signToken({ id: admin.id, name: admin.name!, tv: 0 })
  })

  afterEach(async () => {
    setAuth(null)
    resetPredictionGuardState()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await prisma.marketPicture.deleteMany()
    await prisma.marketFile.deleteMany()
    await prisma.schemePackage.deleteMany()
  })

  it('M1: concurrent PATCH + hide, PATCH + show, and hide + show keep DB and R2 buckets consistent', async () => {
    // 1A: PATCH concurrent with admin hide on PUBLISHED item.
    const createRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({ kind: 'theme', name: 'M1初始', content: sampleTheme('m1a') }),
      }),
    )
    expect(createRes.status).toBe(201)
    const itemA = (await createRes.json()).item

    // 1A-1: PATCH starts while PUBLISHED, pauses during publish of file2 while hide runs concurrently.
    const patchPubStarted = makeDeferred()
    const releasePatchPub = makeDeferred()
    let pausedPatchPub = false
    fetchHook = async (url, _req, next) => {
      if (!pausedPatchPub && url.pathname.startsWith('/internal/publish/')) {
        pausedPatchPub = true
        const resp = await next()
        patchPubStarted.resolve()
        await releasePatchPub.promise
        return resp
      }
      return await next()
    }
    const patchRace = patchItem(
      makeRequest(`http://localhost/api/market/items/${itemA.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ name: 'M1抢先改名' }),
      }),
      { params: Promise.resolve({ id: itemA.id }) },
    )
    await patchPubStarted.promise

    const hideRaceRes = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${itemA.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: '并发隐藏1' }),
      }),
      { params: Promise.resolve({ id: itemA.id }) },
    )
    expect(hideRaceRes.status).toBe(200)
    releasePatchPub.resolve()
    const patchRaceRes = await patchRace
    expect([200, 503]).toContain(patchRaceRes.status)
    fetchHook = null
    await assertRules1And2()

    // Restore to PUBLISHED for 1A-2.
    expect(
      (
        await adminModerate(
          makeRequest(`http://localhost/api/admin/market/${itemA.id}`, {
            method: 'POST',
            token: adminToken,
            body: JSON.stringify({ action: 'show' }),
          }),
          { params: Promise.resolve({ id: itemA.id }) },
        )
      ).status,
    ).toBe(200)

    // 1A-2: hide pauses during unpublish while PATCH runs concurrently.
    const unpubStarted = makeDeferred()
    const releaseUnpub = makeDeferred()
    let pausedOnce = false
    fetchHook = async (url, _req, next) => {
      if (!pausedOnce && url.pathname.startsWith('/internal/unpublish/')) {
        pausedOnce = true
        unpubStarted.resolve()
        await releaseUnpub.promise
      }
      return await next()
    }

    const hidePromise = adminModerate(
      makeRequest(`http://localhost/api/admin/market/${itemA.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: '并发隐藏2' }),
      }),
      { params: Promise.resolve({ id: itemA.id }) },
    )
    await unpubStarted.promise

    const patchPromise = patchItem(
      makeRequest(`http://localhost/api/market/items/${itemA.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ name: 'M1并发改名' }),
      }),
      { params: Promise.resolve({ id: itemA.id }) },
    )
    await new Promise((r) => setTimeout(r, 40))
    releaseUnpub.resolve()
    const [hideRes, patchRes] = await Promise.all([hidePromise, patchPromise])
    expect(hideRes.status).toBe(200)
    expect([200, 503]).toContain(patchRes.status)
    fetchHook = null

    await assertRules1And2()

    // 1B: PATCH (hidden item) concurrent with admin show.
    const pubStarted = makeDeferred()
    const releasePub = makeDeferred()
    let pausedPub = false
    fetchHook = async (url, _req, next) => {
      if (!pausedPub && url.pathname.startsWith('/internal/publish/')) {
        pausedPub = true
        pubStarted.resolve()
        await releasePub.promise
      }
      return await next()
    }

    const showPromise = adminModerate(
      makeRequest(`http://localhost/api/admin/market/${itemA.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'show' }),
      }),
      { params: Promise.resolve({ id: itemA.id }) },
    )
    await pubStarted.promise

    const patchHiddenPromise = patchItem(
      makeRequest(`http://localhost/api/market/items/${itemA.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ name: 'M1隐藏态并发改名' }),
      }),
      { params: Promise.resolve({ id: itemA.id }) },
    )
    await new Promise((r) => setTimeout(r, 40))

    releasePub.resolve()
    const [showRes, patchHiddenRes] = await Promise.all([showPromise, patchHiddenPromise])
    expect([200, 503]).toContain(patchHiddenRes.status)
    expect(showRes.status).toBe(200)
    fetchHook = null

    await assertRules1And2()

    // 1C: Concurrent admin hide + admin show on the same item.
    const hidePause = makeDeferred()
    const releaseHide = makeDeferred()
    let pausedHideC = false
    fetchHook = async (url, _req, next) => {
      if (!pausedHideC && url.pathname.startsWith('/internal/unpublish/')) {
        pausedHideC = true
        const resp = await next()
        hidePause.resolve()
        await releaseHide.promise
        return resp
      }
      return await next()
    }

    const hideC = adminModerate(
      makeRequest(`http://localhost/api/admin/market/${itemA.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: '并发下架' }),
      }),
      { params: Promise.resolve({ id: itemA.id }) },
    )
    await hidePause.promise

    const showC = adminModerate(
      makeRequest(`http://localhost/api/admin/market/${itemA.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'show' }),
      }),
      { params: Promise.resolve({ id: itemA.id }) },
    )
    await new Promise((r) => setTimeout(r, 40))
    releaseHide.resolve()
    const [hideCRes, showCRes] = await Promise.all([hideC, showC])
    expect(hideCRes.status).toBe(200)
    expect(showCRes.status).toBe(200)
    fetchHook = null

    await assertRules1And2()
  })

  it('M2: PATCH enforces 30/hr rate limit, skips file upload on no-op, and leaks no CDN file on P2002', async () => {
    const rA = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({ kind: 'keyboard', name: 'KB-A', content: sampleKeyboard('m2') }),
      }),
    )
    expect(rA.status).toBe(201)
    const itemA = (await rA.json()).item

    const rB = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({ kind: 'keyboard', name: 'KB-B', content: sampleKeyboard('m2') }),
      }),
    )
    expect(rB.status).toBe(201)
    const itemB = (await rB.json()).item

    // 1. No-op PATCH does not create a new file.
    const fileCountBeforeNoop = await prisma.marketFile.count()
    const noopRes = await patchItem(
      makeRequest(`http://localhost/api/market/items/${itemA.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ name: 'KB-A' }),
      }),
      { params: Promise.resolve({ id: itemA.id }) },
    )
    expect(noopRes.status).toBe(200)
    expect(await prisma.marketFile.count()).toBe(fileCountBeforeNoop)

    // 2. P2002 conflict (renaming B to A) returns 400 invalid and leaves zero extra CDN objects.
    const dupRes = await patchItem(
      makeRequest(`http://localhost/api/market/items/${itemB.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ name: 'KB-A' }),
      }),
      { params: Promise.resolve({ id: itemB.id }) },
    )
    expect(dupRes.status).toBe(400)
    expect((await dupRes.json()).code).toBe('invalid')
    await assertRules1And2()

    // 3. Rate limit: 30 PATCHes per hour; 31st returns 429 rate_limited + Retry-After.
    // Already used 2 PATCHes (noop + dup). Run 28 more to hit 30.
    for (let i = 0; i < 28; i++) {
      const p = await patchItem(
        makeRequest(`http://localhost/api/market/items/${itemA.id}`, {
          method: 'PATCH',
          token: ownerToken,
          body: JSON.stringify({ name: `KB-A-${i}` }),
        }),
        { params: Promise.resolve({ id: itemA.id }) },
      )
      expect(p.status).toBe(200)
    }
    await assertRules1And2()

    const overLimit = await patchItem(
      makeRequest(`http://localhost/api/market/items/${itemA.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ name: 'KB-A-over' }),
      }),
      { params: Promise.resolve({ id: itemA.id }) },
    )
    expect(overLimit.status).toBe(429)
    expect((await overLimit.json()).code).toBe('rate_limited')
    expect(Number(overLimit.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
  })

  it('M3: scheme POST /items retry succeeds after publish timeout (that worked) and parallel same-packageId never returns 400', async () => {
    // 3A: publishObject succeeds inside worker, then HTTP response times out -> 503; retry succeeds with 201!
    const pkg1 = await uploadSchemePackage(ownerToken, 'm3-timeout-zip')
    let timedOutOnce = false
    fetchHook = async (url, _req, next) => {
      if (!timedOutOnce && url.pathname.startsWith('/internal/publish/')) {
        timedOutOnce = true
        await next() // Worker actually moved the file to CDN!
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      }
      return await next()
    }

    const body1 = JSON.stringify({
      kind: 'scheme',
      name: '超时重试方案',
      source: 'https://github.com/example/m3',
      packageId: pkg1.packageId,
      content: sampleSchemeInfo('m3a'),
    })
    const firstTry = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: body1,
      }),
    )
    expect(firstTry.status).toBe(503)
    expect((await firstTry.json()).code).toBe('unavailable')
    fetchHook = null

    // Even before retry, no unlinked file is stuck in public CDN (Rule 2)!
    await assertRules1And2()

    // Retry must succeed with 201 (Rule 3), never 400!
    const retry = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: body1,
      }),
    )
    expect(retry.status).toBe(201)
    await assertRules1And2()

    // 3B: Parallel POST /items with same packageId when Req A finishes publish before Req B calls head.
    const pkg2 = await uploadSchemePackage(ownerToken, 'm3-parallel-zip')
    const publishDone = makeDeferred()
    const releaseA = makeDeferred()
    let pausedA = false
    fetchHook = async (url, _req, next) => {
      if (!pausedA && url.pathname.startsWith('/internal/publish/')) {
        pausedA = true
        const resp = await next()
        publishDone.resolve()
        await releaseA.promise
        return resp
      }
      return await next()
    }

    const body2 = JSON.stringify({
      kind: 'scheme',
      name: '并发同包方案',
      source: 'https://github.com/example/m3b',
      packageId: pkg2.packageId,
      content: sampleSchemeInfo('m3b'),
    })
    const reqA = postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: body2,
      }),
    )
    await publishDone.promise

    // Req B starts after Req A moved object out of BUCKET into CDN, before Req A enters DB tx.
    const reqB = postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: body2,
      }),
    )
    // Wait briefly so Req B runs headObject while Req A is still paused, then release A.
    await new Promise((r) => setTimeout(r, 30))
    releaseA.resolve()

    const [resA, resB] = await Promise.all([reqA, reqB])
    fetchHook = null
    expect([resA.status, resB.status].sort()).toEqual([200, 201])
    await assertRules1And2()
  })

  it('M4: DELETE removes file from public CDN immediately, and prioritizes public leftovers in GC when store fails during DELETE', async () => {
    // 4A: Normal DELETE removes file from public CDN at once (without waiting 660s).
    const res1 = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({ kind: 'theme', name: '立即下架主题', content: sampleTheme('m4a') }),
      }),
    )
    expect(res1.status).toBe(201)
    const item1 = (await res1.json()).item
    expect((await fetch(item1.fileUrl)).status).toBe(200)

    const del1 = await deleteItem(
      makeRequest(`http://localhost/api/market/items/${item1.id}`, {
        method: 'DELETE',
        token: ownerToken,
      }),
      { params: Promise.resolve({ id: item1.id }) },
    )
    expect(del1.status).toBe(204)
    expect((await fetch(item1.fileUrl)).status).toBe(404)
    await assertRules1And2()

    // 4B: Store unavailable during DELETE -> item is still deleted (204), and GC removes the
    // public leftover immediately (without 660s wait) ahead of older expired private uploads.
    const res2 = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({ kind: 'theme', name: '断网删除主题', content: sampleTheme('m4b') }),
      }),
    )
    expect(res2.status).toBe(201)
    const item2 = (await res2.json()).item

    // Seed 6 older expired private uploads that would otherwise fill GC's LIMIT 5 batch!
    for (let i = 0; i < 6; i++) {
      const key = `market/schemes/11111111-1111-1111-1111-11111111110${i}.zip`
      const b = Buffer.from(`old-private-${i}`)
      const sha = createHash('sha256').update(b).digest('hex')
      await privateBucket.put(key, new Response(b).body!, {
        sha256: sha,
        httpMetadata: { contentType: 'application/zip' },
      })
      await prisma.marketFile.create({
        data: {
          id: `old_priv_${i}`,
          userId: owner.id,
          itemId: null,
          size: b.byteLength,
          sha256: sha,
          storageKey: key,
          createAt: new Date(Date.now() - PACKAGE_UPLOAD_RETENTION_MS - (60 - i) * 1000),
        },
      })
    }

    // Store fails during DELETE.
    fetchHook = async () => new Response('down', { status: 502 })
    const del2 = await deleteItem(
      makeRequest(`http://localhost/api/market/items/${item2.id}`, {
        method: 'DELETE',
        token: ownerToken,
      }),
      { params: Promise.resolve({ id: item2.id }) },
    )
    expect(del2.status).toBe(204)
    expect(await prisma.marketItem.findUnique({ where: { id: item2.id } })).toBeNull()

    // Store recovers -> ONE GC pass (LIMIT 5) must remove the brand-new public leftover FIRST!
    fetchHook = null
    await collectMarketFileGarbage()
    expect((await fetch(item2.fileUrl)).status).toBe(404)
    await assertRules1And2()
  })

  it('M5: limit_reached checks limits before store and never leaves unlinked files in public CDN', async () => {
    // 5A: At 10/10 schemes, POST /items rejects with 409 before calling publishObject, and CDN stays clean.
    const baseTime = new Date('2026-12-28T01:00:00.000Z')
    await prisma.marketItem.createMany({
      data: Array.from({ length: MARKET_SCHEME_LIMIT - 1 }, (_, i) => ({
        id: `seed_scheme_${i}`,
        userId: owner.id,
        kind: 'scheme' as const,
        name: `Seed Scheme ${i}`,
        description: '',
        source: '本地',
        formatVersion: 1,
        content: sampleSchemeInfo(`seed${i}`),
        contentHash: `${i}`.repeat(64),
        contentBytes: 100,
        status: 'PUBLISHED' as const,
        publishedAt: new Date(baseTime.getTime() + i * 1000),
      })),
    })

    const pkg1 = await uploadSchemePackage(ownerToken, 'scheme-10th-zip')
    const pkg2 = await uploadSchemePackage(ownerToken, 'NOT-EVEN-A-ZIP-PUBLIC-LEAK')
    const r10 = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'scheme',
          name: '第10个方案',
          source: '本地',
          packageId: pkg1.packageId,
          content: sampleSchemeInfo('ten'),
        }),
      }),
    )
    expect(r10.status).toBe(201)

    let publishCalledForPkg2 = false
    fetchHook = async (url, _req, next) => {
      if (url.pathname.startsWith('/internal/publish/')) {
        publishCalledForPkg2 = true
      }
      return await next()
    }
    const r11 = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'scheme',
          name: '超限方案',
          source: '本地',
          packageId: pkg2.packageId,
          content: sampleSchemeInfo('eleven'),
        }),
      }),
    )
    fetchHook = null
    expect(r11.status).toBe(409)
    expect((await r11.json()).code).toBe('limit_reached')
    expect(publishCalledForPkg2).toBe(false)
    await assertRules1And2()

    // 5B: 4 parallel theme uploads at 29/30 items -> 1 succeeds (201), 3 get 409, ZERO leaked to CDN!
    await prisma.rateLimitBucket.deleteMany()
    const existingCount = await prisma.marketItem.count({
      where: { userId: owner.id, status: 'PUBLISHED' },
    })
    const needToReach29 = MARKET_ITEM_LIMIT - 1 - existingCount
    await prisma.marketItem.createMany({
      data: Array.from({ length: needToReach29 }, (_, i) => {
        const c = sampleTheme(`fill-${i}`)
        return {
          id: `seed_fill_${i}`,
          userId: owner.id,
          kind: 'theme' as const,
          name: `Fill ${i}`,
          description: '',
          formatVersion: 3,
          content: c,
          contentHash: createHash('sha256').update(c).digest('hex'),
          contentBytes: Buffer.byteLength(c, 'utf8'),
          status: 'PUBLISHED' as const,
          publishedAt: new Date(baseTime.getTime() + (50 + i) * 1000),
        }
      }),
    })

    const responses = await Promise.all(
      [0, 1, 2, 3].map((i) =>
        postItem(
          makeRequest('http://localhost/api/market/items', {
            method: 'POST',
            token: ownerToken,
            body: JSON.stringify({
              kind: 'theme',
              name: `并发主题 ${i}`,
              content: sampleTheme(`race30-${i}`),
            }),
          }),
        ),
      ),
    )
    expect(responses.map((r) => r.status).sort()).toEqual([201, 409, 409, 409])
    await assertRules1And2()
  })

  it('S1, S4, S5: concurrent DELETE+hide/show returns 404, SQL default createAt is UTC, concurrent PATCH prevents lost updates', async () => {
    // S4: SQL INSERT omitting createAt stores UTC under Asia/Shanghai timezone.
    await prisma.$executeRaw`
      INSERT INTO "market_files" (id, size, sha256, "storageKey")
      VALUES ('s4_tz_probe', 10, ${'a'.repeat(64)}, 'market/themes/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.json')
    `
    const [tzRow] = await prisma.$queryRaw<Array<{ ageMs: number }>>`
      SELECT (EXTRACT(EPOCH FROM ((clock_timestamp() AT TIME ZONE 'UTC') - "createAt")) * 1000)::double precision AS "ageMs"
      FROM "market_files"
      WHERE id = 's4_tz_probe'
    `
    expect(Math.abs(tzRow.ageMs)).toBeLessThan(5_000)

    // S1: DELETE concurrent with admin show -> show returns 404 not_found (never 503) and leaves no CDN file.
    const res1 = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({ kind: 'theme', name: 'S1主题', content: sampleTheme('s1') }),
      }),
    )
    expect(res1.status).toBe(201)
    const item1 = (await res1.json()).item

    const pubPause = makeDeferred()
    const releasePub = makeDeferred()
    let paused = false
    fetchHook = async (url, _req, next) => {
      if (!paused && url.pathname.startsWith('/internal/publish/')) {
        paused = true
        const resp = await next()
        pubPause.resolve()
        await releasePub.promise
        return resp
      }
      return await next()
    }
    const showDuringDel = adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item1.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'show' }),
      }),
      { params: Promise.resolve({ id: item1.id }) },
    )
    await pubPause.promise

    const delDuringShow = deleteItem(
      makeRequest(`http://localhost/api/market/items/${item1.id}`, {
        method: 'DELETE',
        token: ownerToken,
      }),
      { params: Promise.resolve({ id: item1.id }) },
    )
    await new Promise((r) => setTimeout(r, 40))
    releasePub.resolve()

    const [showDelRes, delRes] = await Promise.all([showDuringDel, delDuringShow])
    fetchHook = null
    expect(delRes.status).toBe(204)
    expect(showDelRes.status).toBe(404)
    expect((await showDelRes.json()).code).toBe('not_found')
    await assertRules1And2()

    // S5a: Concurrent PATCH on theme -> one succeeds (200), the stale one gets 503 (no lost update).
    const res2 = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({ kind: 'theme', name: 'S5原名', description: '原简介', content: sampleTheme('s5') }),
      }),
    )
    expect(res2.status).toBe(201)
    const item2 = (await res2.json()).item

    const patch1Paused = makeDeferred()
    const releasePatch1 = makeDeferred()
    let pausedPatch1 = false
    fetchHook = async (url, _req, next) => {
      if (!pausedPatch1 && url.pathname.startsWith('/internal/publish/')) {
        pausedPatch1 = true
        const resp = await next()
        patch1Paused.resolve()
        await releasePatch1.promise
        return resp
      }
      return await next()
    }
    const p1 = patchItem(
      makeRequest(`http://localhost/api/market/items/${item2.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ name: 'S5新名' }),
      }),
      { params: Promise.resolve({ id: item2.id }) },
    )
    await patch1Paused.promise
    const p2Res = await patchItem(
      makeRequest(`http://localhost/api/market/items/${item2.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ description: 'S5新简介' }),
      }),
      { params: Promise.resolve({ id: item2.id }) },
    )
    expect(p2Res.status).toBe(200)
    releasePatch1.resolve()
    const p1Res = await p1
    fetchHook = null
    expect(p1Res.status).toBe(503)
    const afterS5Theme = await prisma.marketItem.findUniqueOrThrow({ where: { id: item2.id } })
    expect(afterS5Theme.description).toBe('S5新简介')
    await assertRules1And2()

    // S5b: Concurrent PATCH on scheme ({ name } + { source }) preserves both fields!
    const pkg = await uploadSchemePackage(ownerToken, 's5-scheme-zip')
    const res3 = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'scheme',
          name: 'S5方案',
          source: '初始来源',
          packageId: pkg.packageId,
          content: sampleSchemeInfo('s5s'),
        }),
      }),
    )
    expect(res3.status).toBe(201)
    const item3 = (await res3.json()).item
    const [sp1, sp2] = await Promise.all([
      patchItem(
        makeRequest(`http://localhost/api/market/items/${item3.id}`, {
          method: 'PATCH',
          token: ownerToken,
          body: JSON.stringify({ name: 'S5方案改名' }),
        }),
        { params: Promise.resolve({ id: item3.id }) },
      ),
      patchItem(
        makeRequest(`http://localhost/api/market/items/${item3.id}`, {
          method: 'PATCH',
          token: ownerToken,
          body: JSON.stringify({ source: 'S5新来源' }),
        }),
        { params: Promise.resolve({ id: item3.id }) },
      ),
    ])
    expect(sp1.status).toBe(200)
    expect(sp2.status).toBe(200)
    const afterS5Scheme = await prisma.marketItem.findUniqueOrThrow({ where: { id: item3.id } })
    expect(afterS5Scheme.name).toBe('S5方案改名')
    expect(afterS5Scheme.source).toBe('S5新来源')
    await assertRules1And2()
  }, 15_000)

  it('fuzz: 220 seeded rounds of random create/PATCH/delete/hide/show and publish timeouts uphold rules 1, 2 and 3 after every round', async () => {
    function mulberry32(seed: number) {
      let a = seed >>> 0
      return () => {
        a = (a + 0x6d2b79f5) >>> 0
        let t = Math.imul(a ^ (a >>> 15), 1 | a)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
      }
    }

    const rand = mulberry32(0x20261230)
    const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)]

    interface TrackedItem {
      id: string
      kind: 'theme' | 'keyboard' | 'scheme'
    }
    interface PendingScheme {
      packageId: string
      tag: string
    }

    const tracked: TrackedItem[] = []
    const retryPackages: PendingScheme[] = []
    const retryPictureIds: string[] = []
    let seq = 0
    let publishTimeoutsInjected = 0
    let retrySuccesses = 0
    let picturedThemesCreated = 0

    // Pre-build a small pool of tiny clean JPEGs & transparent PNGs so pictured themes run fast.
    const fuzzPicturePool: Array<{ bytes: Buffer; contentType: 'image/jpeg' | 'image/png' }> = []
    for (let i = 0; i < 16; i++) {
      if (i % 2 === 0) {
        const bytes = await sharp({
          create: {
            width: 32,
            height: 32,
            channels: 3,
            background: { r: (i * 29 + 10) % 256, g: (i * 53 + 20) % 256, b: (i * 97 + 30) % 256 },
          },
        })
          .jpeg({ quality: 80, progressive: false })
          .toBuffer()
        fuzzPicturePool.push({ bytes, contentType: 'image/jpeg' })
      } else {
        const rawPng = await sharp({
          create: {
            width: 32,
            height: 32,
            channels: 4,
            background: {
              r: (i * 41 + 15) % 256,
              g: (i * 67 + 25) % 256,
              b: (i * 83 + 35) % 256,
              alpha: 0.6,
            },
          },
        })
          .png()
          .toBuffer()
        fuzzPicturePool.push({ bytes: stripPngToAllowedChunks(rawPng), contentType: 'image/png' })
      }
    }

    const makeOp = async (opKind: number): Promise<void> => {
      // Clear rate limits periodically so all 220 rounds exercise DB + storage paths.
      if (seq % 4 === 0) {
        await prisma.rateLimitBucket.deleteMany()
      }

      if (opKind === 0) {
        // Create theme (~80% with 1-2 custom pictures, including retrying unused pictures after 503).
        const tag = `ft${++seq}`
        const picIds: string[] = []
        if (rand() < 0.8) {
          const desiredPics = rand() < 0.5 ? 1 : 2
          for (let p = 0; p < desiredPics; p++) {
            if (retryPictureIds.length > 0 && rand() < 0.5) {
              const reusedId = retryPictureIds.shift()!
              if (!picIds.includes(reusedId)) {
                picIds.push(reusedId)
                continue
              }
            }
            const sample = fuzzPicturePool[(seq + p) % fuzzPicturePool.length]
            const upRes = await runWithAuth(ownerToken, () =>
              postPicture(makePictureRequest(sample.bytes, sample.contentType, ownerToken)),
            )
            expect([200, 201, 409, 503]).toContain(upRes.status)
            if (upRes.status === 200 || upRes.status === 201) {
              const { picture } = await upRes.json()
              if (!picIds.includes(picture.id)) {
                picIds.push(picture.id)
              }
            }
          }
        }
        const res = await runWithAuth(ownerToken, () =>
          postItem(
            makeRequest('http://localhost/api/market/items', {
              method: 'POST',
              token: ownerToken,
              body: JSON.stringify({
                kind: 'theme',
                name: `FuzzT-${tag}`,
                content: sampleTheme(tag, picIds),
              }),
            }),
          ),
        )
        expect([200, 201, 409, 503]).toContain(res.status)
        if (res.status === 201) {
          const { item } = await res.json()
          tracked.push({ id: item.id, kind: 'theme' })
          if (picIds.length > 0) picturedThemesCreated++
        } else if (res.status === 503 && picIds.length > 0) {
          for (const id of picIds) retryPictureIds.push(id)
        }
        return
      }

      if (opKind === 1) {
        // Create keyboard
        const tag = `fk${++seq}`
        const res = await runWithAuth(ownerToken, () =>
          postItem(
            makeRequest('http://localhost/api/market/items', {
              method: 'POST',
              token: ownerToken,
              body: JSON.stringify({
                kind: 'keyboard',
                name: `FuzzK-${tag}`,
                content: sampleKeyboard(tag),
              }),
            }),
          ),
        )
        expect([200, 201, 409, 503]).toContain(res.status)
        if (res.status === 201) {
          const { item } = await res.json()
          tracked.push({ id: item.id, kind: 'keyboard' })
        }
        return
      }

      if (opKind === 2) {
        // Create scheme (or retry a timed-out packageId, verifying Rule 3: never 400!)
        let pkgId: string
        let tag: string
        let isRetry = false
        if (retryPackages.length > 0 && rand() < 0.7) {
          const pending = retryPackages.shift()!
          pkgId = pending.packageId
          tag = pending.tag
          isRetry = true
        } else {
          tag = `fs${++seq}`
          const bytes = Buffer.from(`fuzz-zip-${tag}`, 'utf8')
          const sha256 = createHash('sha256').update(bytes).digest('hex')
          const pkgRes = await runWithAuth(ownerToken, () =>
            postPackage(
              makeRequest('http://localhost/api/market/packages', {
                method: 'POST',
                token: ownerToken,
                body: JSON.stringify({ size: bytes.byteLength, sha256 }),
              }),
            ),
          )
          if (pkgRes.status === 409) return // hit 10-scheme or 3-open-uploads cap
          expect(pkgRes.status).toBe(201)
          const { packageId, uploadUrl, headers } = await pkgRes.json()
          const putRes = await fetch(uploadUrl, { method: 'PUT', headers, body: bytes })
          expect(putRes.status).toBe(201)
          pkgId = packageId
        }

        const reqBody = JSON.stringify({
          kind: 'scheme',
          name: `FuzzS-${tag}`,
          source: 'https://github.com/example/fuzz',
          packageId: pkgId,
          content: sampleSchemeInfo(tag),
        })

        // Occasionally send two parallel POST /items with the SAME packageId.
        if (!isRetry && rand() < 0.35) {
          const [r1, r2] = await Promise.all([
            runWithAuth(ownerToken, () =>
              postItem(
                makeRequest('http://localhost/api/market/items', {
                  method: 'POST',
                  token: ownerToken,
                  body: reqBody,
                }),
              ),
            ),
            runWithAuth(ownerToken, () =>
              postItem(
                makeRequest('http://localhost/api/market/items', {
                  method: 'POST',
                  token: ownerToken,
                  body: reqBody,
                }),
              ),
            ),
          ])
          for (const r of [r1, r2]) {
            expect([200, 201, 409, 503]).toContain(r.status)
            if (r.status === 201) {
              const { item } = await r.json()
              tracked.push({ id: item.id, kind: 'scheme' })
            }
          }
          if (r1.status === 503 && r2.status === 503) {
            retryPackages.push({ packageId: pkgId, tag })
          }
          return
        }

        const res = await runWithAuth(ownerToken, () =>
          postItem(
            makeRequest('http://localhost/api/market/items', {
              method: 'POST',
              token: ownerToken,
              body: reqBody,
            }),
          ),
        )
        // Rule 3: a retry after 503 MUST NEVER turn into 400!
        expect([200, 201, 409, 503]).toContain(res.status)
        if (res.status === 201) {
          const { item } = await res.json()
          tracked.push({ id: item.id, kind: 'scheme' })
          if (isRetry) retrySuccesses++
        } else if (res.status === 200 && isRetry) {
          retrySuccesses++
        } else if (res.status === 503) {
          retryPackages.push({ packageId: pkgId, tag })
        }
        return
      }

      if (tracked.length === 0) return
      const target = pick(tracked)

      if (opKind === 3) {
        // PATCH item
        const body =
          target.kind === 'scheme'
            ? JSON.stringify({ name: `Patched-${++seq}`, source: `来源-${seq}` })
            : rand() < 0.25
              ? JSON.stringify({ description: `Desc-${++seq}` })
              : JSON.stringify({ name: `Patched-${++seq}` })
        const res = await runWithAuth(ownerToken, () =>
          patchItem(
            makeRequest(`http://localhost/api/market/items/${target.id}`, {
              method: 'PATCH',
              token: ownerToken,
              body,
            }),
            { params: Promise.resolve({ id: target.id }) },
          ),
        )
        expect([200, 400, 404, 503]).toContain(res.status)
        return
      }

      if (opKind === 4) {
        // Admin hide
        const res = await runWithAuth(adminToken, () =>
          adminModerate(
            makeRequest(`http://localhost/api/admin/market/${target.id}`, {
              method: 'POST',
              token: adminToken,
              body: JSON.stringify({ action: 'hide', note: `Hide-${++seq}` }),
            }),
            { params: Promise.resolve({ id: target.id }) },
          ),
        )
        expect([200, 404, 503]).toContain(res.status)
        return
      }

      if (opKind === 5) {
        // Admin show
        const res = await runWithAuth(adminToken, () =>
          adminModerate(
            makeRequest(`http://localhost/api/admin/market/${target.id}`, {
              method: 'POST',
              token: adminToken,
              body: JSON.stringify({ action: 'show' }),
            }),
            { params: Promise.resolve({ id: target.id }) },
          ),
        )
        expect([200, 404, 503]).toContain(res.status)
        return
      }

      // opKind === 6: DELETE item
      const res = await runWithAuth(ownerToken, () =>
        deleteItem(
          makeRequest(`http://localhost/api/market/items/${target.id}`, {
            method: 'DELETE',
            token: ownerToken,
          }),
          { params: Promise.resolve({ id: target.id }) },
        ),
      )
      expect([204, 403, 404]).toContain(res.status)
      if (res.status === 204) {
        const idx = tracked.findIndex((x) => x.id === target.id)
        if (idx >= 0) tracked.splice(idx, 1)
      }
    }

    const ROUNDS = 220
    for (let round = 0; round < ROUNDS; round++) {
      // Inject a publish (or unpublish) timeout that ACTUALLY WORKED in ~30% of rounds.
      const faultMode = rand()
      let faultFired = false
      if (faultMode < 0.25) {
        fetchHook = async (url, _req, next) => {
          if (!faultFired && url.pathname.startsWith('/internal/publish/')) {
            faultFired = true
            publishTimeoutsInjected++
            await next() // Worked in store before timeout!
            throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
          }
          return await next()
        }
      } else if (faultMode < 0.35) {
        fetchHook = async (url, _req, next) => {
          if (!faultFired && url.pathname.startsWith('/internal/unpublish/')) {
            faultFired = true
            await next() // Worked in store before timeout!
            throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
          }
          return await next()
        }
      } else {
        fetchHook = null
      }

      // Mix single and concurrent (2 or 3 parallel) operations per round.
      const concurrency = tracked.length >= 2 && rand() < 0.55 ? (rand() < 0.7 ? 2 : 3) : 1
      const ops: Array<Promise<void>> = []
      for (let c = 0; c < concurrency; c++) {
        // Keep active pool healthy (~3..12 items) while still hitting deletes and caps.
        let opKind: number
        if (tracked.length < 3) {
          opKind = Math.floor(rand() * 3) // create theme/keyboard/scheme
        } else if (tracked.length > 14) {
          opKind = rand() < 0.5 ? 6 : 3 + Math.floor(rand() * 3) // delete or patch/hide/show
        } else {
          opKind = Math.floor(rand() * 7)
        }
        ops.push(makeOp(opKind))
      }

      await Promise.all(ops)
      fetchHook = null

      // Check Rules 1, 2 and 3 after EVERY single round (after clean-up so hidden items are converged).
      await collectMarketFileGarbage()
      await assertRules1And2()
    }

    // Drain any remaining retryPackages with no faults to confirm Rule 3 holds for every timed-out package.
    fetchHook = null
    await prisma.rateLimitBucket.deleteMany()
    while (retryPackages.length > 0) {
      const pending = retryPackages.shift()!
      const res = await postItem(
        makeRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: JSON.stringify({
            kind: 'scheme',
            name: `Drain-${pending.tag}`,
            source: 'https://github.com/example/fuzz',
            packageId: pending.packageId,
            content: sampleSchemeInfo(pending.tag),
          }),
        }),
      )
      expect([200, 201, 409]).toContain(res.status)
      if (res.status === 200 || res.status === 201) retrySuccesses++
      await assertRules1And2()
    }

    expect(publishTimeoutsInjected).toBeGreaterThan(10)
    expect(retrySuccesses).toBeGreaterThan(0)
    expect(picturedThemesCreated).toBeGreaterThan(10)
  }, 60_000)

  it('P1A: late publish after 30s timeout during scheme POST /items never deletes BUCKET master copy and retry succeeds', async () => {
    const pkg = await uploadSchemePackage(ownerToken, 'p1a-late-publish-zip')
    const fileRow = await prisma.marketFile.findUniqueOrThrow({ where: { id: pkg.packageId } })
    const key = fileRow.storageKey

    const cdnPutFinished = makeDeferred()
    const releaseLatePublish = makeDeferred()
    let latePublishPromise: Promise<Response> | null = null

    cdnBucket.onAfterPut = async (putKey) => {
      if (putKey === key) {
        cdnBucket.onAfterPut = null
        cdnPutFinished.resolve()
        await releaseLatePublish.promise
      }
    }

    let timedOutOnce = false
    fetchHook = async (url, _req, next) => {
      if (!timedOutOnce && url.pathname.startsWith('/internal/publish/')) {
        timedOutOnce = true
        latePublishPromise = next()
        await cdnPutFinished.promise
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      }
      return await next()
    }

    const reqBody = JSON.stringify({
      kind: 'scheme',
      name: 'P1A超时方案',
      source: 'https://github.com/example/p1a',
      packageId: pkg.packageId,
      content: sampleSchemeInfo('p1a'),
    })
    const attempt1 = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: reqBody,
      }),
    )
    expect(attempt1.status).toBe(503)

    // Let the in-flight Worker publish finish after Node already timed out and ran demote (unpublish).
    fetchHook = null
    releaseLatePublish.resolve()
    expect(latePublishPromise).not.toBeNull()
    await latePublishPromise

    // Master copy must still exist in private BUCKET; never dual-bucket data loss.
    expect(privateBucket.objects.has(key)).toBe(true)

    // Retry must succeed with 201 and serve the ZIP from public CDN.
    const retryRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: reqBody,
      }),
    )
    expect(retryRes.status).toBe(201)
    const { item } = await retryRes.json()
    expect((await fetch(item.fileUrl)).status).toBe(200)
    await assertRules1And2()
  })

  it('P1B: late unpublish after 30s timeout during admin hide followed by admin show never loses the file from both buckets', async () => {
    const pkg = await uploadSchemePackage(ownerToken, 'p1b-hide-show-zip')
    const createRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'scheme',
          name: 'P1B上下架方案',
          source: 'https://github.com/example/p1b',
          packageId: pkg.packageId,
          content: sampleSchemeInfo('p1b'),
        }),
      }),
    )
    expect(createRes.status).toBe(201)
    const { item } = await createRes.json()
    const fileRow = await prisma.marketFile.findUniqueOrThrow({ where: { itemId: item.id } })
    const key = fileRow.storageKey

    const unpublishBeforeCdnDelete = makeDeferred()
    const releaseLateUnpublish = makeDeferred()
    let lateUnpublishPromise: Promise<Response> | null = null

    cdnBucket.onBeforeDelete = async (delKey) => {
      if (delKey === key) {
        cdnBucket.onBeforeDelete = null
        unpublishBeforeCdnDelete.resolve()
        await releaseLateUnpublish.promise
      }
    }

    let timedOutOnce = false
    fetchHook = async (url, _req, next) => {
      if (!timedOutOnce && url.pathname.startsWith('/internal/unpublish/')) {
        timedOutOnce = true
        lateUnpublishPromise = next()
        await unpublishBeforeCdnDelete.promise
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      }
      return await next()
    }

    const hideRes = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: 'P1B超时下架' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(hideRes.status).toBe(503)

    // Admin calls show while late unpublish #1 is still paused right before CDN.delete(key).
    fetchHook = null
    const showRes = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'show' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(showRes.status).toBe(200)

    // Now late unpublish #1 finishes CDN.delete(key).
    releaseLateUnpublish.resolve()
    expect(lateUnpublishPromise).not.toBeNull()
    await lateUnpublishPromise

    // Master copy must still exist in private BUCKET (no permanent dual-bucket loss).
    expect(privateBucket.objects.has(key)).toBe(true)

    // Repeating admin show restores CDN cleanly to 200 OK.
    const recoverShowRes = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'show' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(recoverShowRes.status).toBe(200)
    expect((await fetch(item.fileUrl)).status).toBe(200)
    await assertRules1And2()
  })

  it('P2: late publish finishing CDN.put after admin show or scheme POST timeout is cleaned up on the next GC pass', async () => {
    // 2A: admin show timeout while CDN.put is still streaming.
    const createRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({ kind: 'theme', name: 'P2迟到上架主题', content: sampleTheme('p2a') }),
      }),
    )
    expect(createRes.status).toBe(201)
    const { item } = await createRes.json()
    const fileRow = await prisma.marketFile.findUniqueOrThrow({ where: { itemId: item.id } })
    const key = fileRow.storageKey

    const hideRes = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: '先隐藏' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(hideRes.status).toBe(200)
    expect((await fetch(`https://dl.keytao.rea.ink/${key}`)).status).toBe(404)

    const publishPausedBeforeCdnPut = makeDeferred()
    const releaseLatePublish = makeDeferred()
    let latePublishPromise: Promise<Response> | null = null

    cdnBucket.onBeforePut = async (putKey) => {
      if (putKey === key) {
        cdnBucket.onBeforePut = null
        publishPausedBeforeCdnPut.resolve()
        await releaseLatePublish.promise
      }
    }

    let timedOutOnce = false
    fetchHook = async (url, _req, next) => {
      if (!timedOutOnce && url.pathname.startsWith('/internal/publish/')) {
        timedOutOnce = true
        latePublishPromise = next()
        await publishPausedBeforeCdnPut.promise
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      }
      return await next()
    }

    const showRes = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'show' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(showRes.status).toBe(503)

    // Late publish #1 now finishes CDN.put while DB still says HIDDEN.
    fetchHook = null
    releaseLatePublish.resolve()
    expect(latePublishPromise).not.toBeNull()
    await latePublishPromise

    // Next GC pass must converge HIDDEN item off public CDN while keeping BUCKET master intact.
    await collectMarketFileGarbage()
    expect((await fetch(`https://dl.keytao.rea.ink/${key}`)).status).toBe(404)
    expect(cdnBucket.objects.has(key)).toBe(false)
    expect(privateBucket.objects.has(key)).toBe(true)
    const afterGcFile = await prisma.marketFile.findUniqueOrThrow({ where: { itemId: item.id } })
    expect(afterGcFile.inPublic).toBe(false)
    await assertRules1And2()

    // 2B: scheme POST /items timeout while CDN.put is still streaming.
    const pkg = await uploadSchemePackage(ownerToken, 'p2b-late-scheme-zip')
    const pkgRow = await prisma.marketFile.findUniqueOrThrow({ where: { id: pkg.packageId } })
    const pkgKey = pkgRow.storageKey

    const schemePutPaused = makeDeferred()
    const releaseSchemePublish = makeDeferred()
    let lateSchemePublish: Promise<Response> | null = null

    cdnBucket.onBeforePut = async (putKey) => {
      if (putKey === pkgKey) {
        cdnBucket.onBeforePut = null
        schemePutPaused.resolve()
        await releaseSchemePublish.promise
      }
    }

    let schemeTimedOut = false
    fetchHook = async (url, _req, next) => {
      if (!schemeTimedOut && url.pathname.startsWith('/internal/publish/')) {
        schemeTimedOut = true
        lateSchemePublish = next()
        await schemePutPaused.promise
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      }
      return await next()
    }

    const schemeBody = JSON.stringify({
      kind: 'scheme',
      name: 'P2B迟到方案',
      source: 'https://github.com/example/p2b',
      packageId: pkg.packageId,
      content: sampleSchemeInfo('p2b'),
    })
    const schemeTry1 = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: schemeBody,
      }),
    )
    expect(schemeTry1.status).toBe(503)

    fetchHook = null
    releaseSchemePublish.resolve()
    expect(lateSchemePublish).not.toBeNull()
    await lateSchemePublish

    // GC pulls the unlinked scheme copy off CDN while keeping master in BUCKET for retry.
    await collectMarketFileGarbage()
    expect(cdnBucket.objects.has(pkgKey)).toBe(false)
    expect(privateBucket.objects.has(pkgKey)).toBe(true)

    const schemeRetry = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: schemeBody,
      }),
    )
    expect(schemeRetry.status).toBe(201)
    await assertRules1And2()
  })

  it('P3: failed admin hide keeps item in reported queue, GC un-publishes hidden file, and owner PATCH never clears oldFile.inPublic', async () => {
    // 3A: Failed hide keeps item in filter=reported and GC heals CDN without manual retry.
    const res1 = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({ kind: 'theme', name: 'P3A举报主题', content: sampleTheme('p3a') }),
      }),
    )
    expect(res1.status).toBe(201)
    const item1 = (await res1.json()).item
    const file1 = await prisma.marketFile.findUniqueOrThrow({ where: { itemId: item1.id } })

    const report1 = await reportItem(
      makeRequest(`http://localhost/api/market/items/${item1.id}/report`, {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.11' },
        body: JSON.stringify({ reason: 'spam', detail: 'P3A测试举报' }),
      }),
      { params: Promise.resolve({ id: item1.id }) },
    )
    expect(report1.status).toBe(204)

    fetchHook = async (url, _req, next) => {
      if (
        url.pathname.startsWith('/internal/unpublish/') ||
        url.pathname.startsWith('/internal/delete/')
      ) {
        return new Response('store unavailable', { status: 502 })
      }
      return await next()
    }

    const failedHide1 = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item1.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: 'P3A违规' }),
      }),
      { params: Promise.resolve({ id: item1.id }) },
    )
    expect(failedHide1.status).toBe(503)

    // Item must still appear in filter=reported because file unpublish failed.
    const reportedBeforeGc = await listAdminMarket(
      makeRequest('http://localhost/api/admin/market?filter=reported', { token: adminToken }),
    )
    expect(reportedBeforeGc.status).toBe(200)
    const reportedIds = (await reportedBeforeGc.json()).items.map((x: { id: string }) => x.id)
    expect(reportedIds).toContain(item1.id)

    // Once store recovers, a single GC pass must unpublish the HIDDEN item off CDN.
    fetchHook = null
    await collectMarketFileGarbage()
    expect((await fetch(item1.fileUrl)).status).toBe(404)
    expect(cdnBucket.objects.has(file1.storageKey)).toBe(false)
    expect(privateBucket.objects.has(file1.storageKey)).toBe(true)
    expect((await prisma.marketFile.findUniqueOrThrow({ where: { id: file1.id } })).inPublic).toBe(
      false,
    )

    // Retrying hide succeeds and marks reports handled.
    const okHide1 = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item1.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: 'P3A违规' }),
      }),
      { params: Promise.resolve({ id: item1.id }) },
    )
    expect(okHide1.status).toBe(200)
    const reportedAfterOk = await listAdminMarket(
      makeRequest('http://localhost/api/admin/market?filter=reported', { token: adminToken }),
    )
    const reportedIdsAfter = (await reportedAfterOk.json()).items.map((x: { id: string }) => x.id)
    expect(reportedIdsAfter).not.toContain(item1.id)

    // 3B: Owner PATCH on a HIDDEN item whose hide failed must NEVER wipe oldFile.inPublic to false.
    const res2 = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({ kind: 'theme', name: 'P3B改名主题', content: sampleTheme('p3b') }),
      }),
    )
    expect(res2.status).toBe(201)
    const item2 = (await res2.json()).item
    const oldFile2 = await prisma.marketFile.findUniqueOrThrow({ where: { itemId: item2.id } })

    fetchHook = async (url, _req, next) => {
      if (
        url.pathname.startsWith('/internal/unpublish/') ||
        url.pathname.startsWith('/internal/delete/')
      ) {
        return new Response('store unavailable', { status: 502 })
      }
      return await next()
    }

    const failedHide2 = await adminModerate(
      makeRequest(`http://localhost/api/admin/market/${item2.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: 'P3B违规' }),
      }),
      { params: Promise.resolve({ id: item2.id }) },
    )
    expect(failedHide2.status).toBe(503)

    // Owner PATCHes the HIDDEN item while unpublish is still failing -> PUT to BUCKET succeeds.
    const patchHidden = await patchItem(
      makeRequest(`http://localhost/api/market/items/${item2.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ name: 'P3B隐藏态改名' }),
      }),
      { params: Promise.resolve({ id: item2.id }) },
    )
    expect(patchHidden.status).toBe(200)

    // oldFile2 must STILL have inPublic=true (never wiped to false by PATCH).
    const detachedOldFile = await prisma.marketFile.findUniqueOrThrow({
      where: { id: oldFile2.id },
    })
    expect(detachedOldFile.itemId).toBeNull()
    expect(detachedOldFile.inPublic).toBe(true)

    // Store recovers -> GC removes oldFile2 from CDN immediately.
    fetchHook = null
    await collectMarketFileGarbage()
    expect((await fetch(item2.fileUrl)).status).toBe(404)
    expect(cdnBucket.objects.has(oldFile2.storageKey)).toBe(false)
    await assertRules1And2()
  })

  it('P6: GC within 600s of POST /packages only demotes deleted scheme off CDN so PUT replay stays 409', async () => {
    const pkg = await uploadSchemePackage(ownerToken, 'p6-replay-scheme-zip')
    const createRes = await postItem(
      makeRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'scheme',
          name: 'P6重放方案',
          source: 'https://github.com/example/p6',
          packageId: pkg.packageId,
          content: sampleSchemeInfo('p6'),
        }),
      }),
    )
    expect(createRes.status).toBe(201)
    const { item } = await createRes.json()
    const fileRow = await prisma.marketFile.findUniqueOrThrow({ where: { itemId: item.id } })
    const key = fileRow.storageKey

    // Unpublish fails transiently during DELETE -> row becomes itemId=null, userId=null, inPublic=true.
    fetchHook = async (url, _req, next) => {
      if (
        url.pathname.startsWith('/internal/unpublish/') ||
        url.pathname.startsWith('/internal/delete/')
      ) {
        return new Response('store unavailable', { status: 502 })
      }
      return await next()
    }
    const delRes = await deleteItem(
      makeRequest(`http://localhost/api/market/items/${item.id}`, {
        method: 'DELETE',
        token: ownerToken,
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(delRes.status).toBe(204)

    // Store recovers -> GC runs while still < 600s from POST /packages.
    fetchHook = null
    await collectMarketFileGarbage()

    // Public CDN copy is gone immediately, while private BUCKET master and market_files row stay until token expiry.
    expect(cdnBucket.objects.has(key)).toBe(false)
    expect(privateBucket.objects.has(key)).toBe(true)
    const keptRow = await prisma.marketFile.findUnique({ where: { id: pkg.packageId } })
    expect(keptRow).not.toBeNull()
    expect(keptRow?.inPublic).toBe(false)

    // Replaying the still-valid PUT /u/<token> must return 409 (never 201 leaving an untracked orphan).
    const replayPut = await fetch(pkg.uploadUrl, {
      method: 'PUT',
      headers: pkg.headers,
      body: pkg.bytes,
    })
    expect(replayPut.status).toBe(409)

    // Once past PACKAGE_UPLOAD_RETENTION_MS (token expired), GC deletes both the object and the row.
    await prisma.marketFile.update({
      where: { id: pkg.packageId },
      data: { createAt: new Date(Date.now() - PACKAGE_UPLOAD_RETENTION_MS - 5_000) },
    })
    await collectMarketFileGarbage()
    expect(cdnBucket.objects.has(key)).toBe(false)
    expect(privateBucket.objects.has(key)).toBe(false)
    expect(await prisma.marketFile.findUnique({ where: { id: pkg.packageId } })).toBeNull()
  })
})
