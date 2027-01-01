import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { NextRequest } from 'next/server'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signToken } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { createTestUser } from '@/lib/test/helpers'
import { MARKET_ITEM_LIMIT } from '@/lib/services/market'
import {
  MARKET_PICTURE_MAX_BYTES,
  MARKET_PICTURE_MAX_UNUSED_PER_USER,
  MARKET_PICTURE_ORPHAN_RETENTION_MS,
  MARKET_PICTURE_UPLOAD_RATE_LIMIT,
  runQueuedPictureDecode,
  stripPngToAllowedChunks,
} from '@/lib/services/marketPictures'
import {
  collectMarketFileGarbage,
  syncMarketItemFileLocation,
} from '@/lib/services/marketScheme'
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

import { POST as postPackage } from '@/app/api/market/packages/route'
import { POST as postPicture } from '@/app/api/market/pictures/route'
import { GET as listItems, POST as postItem } from '@/app/api/market/items/route'
import {
  DELETE as deleteItem,
  GET as getItem,
  PATCH as patchItem,
} from '@/app/api/market/items/[id]/route'
import { POST as reportItem } from '@/app/api/market/items/[id]/report/route'
import { GET as listMine } from '@/app/api/market/mine/route'
import { GET as adminList } from '@/app/api/admin/market/route'
import { POST as adminModerate } from '@/app/api/admin/market/[id]/route'

const TEST_FILES_SECRET = 'integration-test-market-pictures-secret'

interface StoredObject {
  bytes: Uint8Array
  sha256: string
  sha256Buf: ArrayBuffer
  contentType: string
}

interface RecordedCall {
  bucket: 'private' | 'cdn'
  op: 'put' | 'delete' | 'head' | 'get'
  key: string
}

class RecordingR2Bucket implements R2BucketBinding {
  readonly objects = new Map<string, StoredObject>()
  constructor(
    private readonly name: 'private' | 'cdn',
    private readonly log: RecordedCall[],
  ) {}

  async head(key: string): Promise<(ObjectMetadata & R2ObjectMeta) | null> {
    this.log.push({ bucket: this.name, op: 'head', key })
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
    this.log.push({ bucket: this.name, op: 'get', key })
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
    this.log.push({ bucket: this.name, op: 'put', key })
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
    this.log.push({ bucket: this.name, op: 'delete', key })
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

function makeJsonRequest(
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
  if (token) headers.authorization = `Bearer ${token}`
  if (options.body !== undefined && !headers['content-type']) {
    headers['content-type'] = 'application/json'
  }
  return new NextRequest(url, {
    method: options.method ?? 'GET',
    headers,
    body: options.body,
  })
}

function makePictureUploadRequest(
  body: Buffer | ReadableStream<Uint8Array>,
  options: {
    token?: string | null
    contentType?: string
    contentLength?: string
    signal?: AbortSignal
  } = {},
): NextRequest {
  const token = options.token ?? null
  setAuth(token)
  const headers = new Headers()
  if (token) headers.set('authorization', `Bearer ${token}`)
  if (options.contentType !== undefined) headers.set('content-type', options.contentType)
  if (options.contentLength !== undefined) headers.set('content-length', options.contentLength)
  const isBuffer = Buffer.isBuffer(body)
  return new NextRequest('http://localhost/api/market/pictures', {
    method: 'POST',
    headers,
    body: isBuffer ? new Uint8Array(body) : body,
    signal: options.signal,
    ...(!isBuffer ? ({ duplex: 'half' } as Record<string, unknown>) : {}),
  })
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.length, 0)
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
}

async function makeJpeg(width: number, height: number, seed = 1): Promise<Buffer> {
  return await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: (seed * 37) % 256, g: (seed * 73) % 256, b: (seed * 113) % 256 },
    },
  })
    .jpeg({ quality: 82 })
    .toBuffer()
}

async function makePng(width: number, height: number, seed = 1, alpha = 0.9): Promise<Buffer> {
  const raw = await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: (seed * 41) % 256, g: (seed * 89) % 256, b: (seed * 53) % 256, alpha },
    },
  })
    .png()
    .toBuffer()
  return stripPngToAllowedChunks(raw)
}

function themeWithPictures(tag: string, picIds: string[]) {
  return JSON.stringify({
    version: 3,
    meta: { id: `my.pictheme-${tag}`, name: `Local ${tag}` },
    light: {
      pc: { panel: { background: '#FFFFFF', backgroundImage: picIds[0] ?? 'ink-mist' } },
      mobile: { keyboard: { backgroundImage: picIds[1] ?? '' } },
    },
    dark: {
      pc: { panel: { background: '#111111', backgroundImage: picIds[2] ?? '' } },
      mobile: { keyboard: { backgroundImage: picIds[3] ?? '' } },
    },
  })
}

describe('Market pictures API & storage lifecycle (DB-backed)', () => {
  let owner: { id: number; name: string | null }
  let ownerToken: string
  let other: { id: number; name: string | null }
  let otherToken: string
  let admin: { id: number; name: string | null }
  let adminToken: string
  let callLog: RecordedCall[]
  let privateBucket: RecordingR2Bucket
  let cdnBucket: RecordingR2Bucket
  let storageFault: ((url: URL, method: string) => Response | null) | null
  let fetchHook: ((url: URL, req: Request, next: () => Promise<Response>) => Promise<Response>) | null

  beforeEach(async () => {
    callLog = []
    privateBucket = new RecordingR2Bucket('private', callLog)
    cdnBucket = new RecordingR2Bucket('cdn', callLog)
    storageFault = null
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
          if (storageFault) {
            const fault = storageFault(url, req.method)
            if (fault) return fault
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
          throw new Error(`Unexpected fetch in marketPicturesApi test: ${req.url}`)
        }
        if (fetchHook) {
          return await fetchHook(url, req, dispatch)
        }
        return await dispatch()
      }),
    )

    owner = await createTestUser({
      name: 'pic_owner',
      email: 'test_pic_owner@example.com',
    })
    ownerToken = await signToken({ id: owner.id, name: owner.name!, tv: 0 })

    other = await createTestUser({
      name: 'pic_other',
      email: 'test_pic_other@example.com',
    })
    otherToken = await signToken({ id: other.id, name: other.name!, tv: 0 })

    admin = await createTestUser({
      name: 'pic_admin',
      email: 'test_pic_admin@example.com',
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
    await prisma.marketPicture.deleteMany()
    await prisma.marketFile.deleteMany()
  })

  it('enforces upload rules: auth, type, lying header, 1 MiB+1 with/without Content-Length, dimensions, APNG, truncated, trailing, EXIF, bomb, retry, 13th unused', async () => {
    const validJpg = await makeJpeg(800, 600, 1)
    const validPng = await makePng(320, 240, 2)

    // Unauthenticated -> 401
    const unauth = await postPicture(
      makePictureUploadRequest(validJpg, { contentType: 'image/jpeg' }),
    )
    expect(unauth.status).toBe(401)
    expect((await unauth.json()).code).toBe('unauthorized')

    // Wrong Content-Type -> 400 invalid
    const wrongType = await postPicture(
      makePictureUploadRequest(validJpg, { token: ownerToken, contentType: 'image/webp' }),
    )
    expect(wrongType.status).toBe(400)
    expect((await wrongType.json()).code).toBe('invalid')

    // Header lies (PNG sent as image/jpeg, JPEG sent as image/png) -> 400 invalid
    const lie1 = await postPicture(
      makePictureUploadRequest(validPng, { token: ownerToken, contentType: 'image/jpeg' }),
    )
    expect(lie1.status).toBe(400)
    expect((await lie1.json()).code).toBe('invalid')

    const lie2 = await postPicture(
      makePictureUploadRequest(validJpg, { token: ownerToken, contentType: 'image/png' }),
    )
    expect(lie2.status).toBe(400)
    expect((await lie2.json()).code).toBe('invalid')

    // 1 MiB + 1 byte WITH Content-Length -> 413 too_large
    const overLimitBuf = Buffer.alloc(MARKET_PICTURE_MAX_BYTES + 1, 0xaa)
    const withCL = await postPicture(
      makePictureUploadRequest(overLimitBuf, {
        token: ownerToken,
        contentType: 'image/jpeg',
        contentLength: String(overLimitBuf.byteLength),
      }),
    )
    expect(withCL.status).toBe(413)
    expect((await withCL.json()).code).toBe('too_large')

    // 1 MiB + 1 byte WITHOUT Content-Length (streaming) -> 413 too_large
    const chunkedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunkSize = 64 * 1024
        let sent = 0
        while (sent < MARKET_PICTURE_MAX_BYTES + 1) {
          const size = Math.min(chunkSize, MARKET_PICTURE_MAX_BYTES + 1 - sent)
          controller.enqueue(new Uint8Array(size))
          sent += size
        }
        controller.close()
      },
    })
    const streamReq = makePictureUploadRequest(chunkedStream, {
      token: ownerToken,
      contentType: 'image/jpeg',
    })
    expect(streamReq.headers.get('content-length')).toBeNull()
    const withoutCL = await postPicture(streamReq)
    expect(withoutCL.status).toBe(413)
    expect((await withoutCL.json()).code).toBe('too_large')

    // 1601 px -> 400 invalid; 15 px -> 400 invalid
    expect(
      (
        await postPicture(
          makePictureUploadRequest(await makeJpeg(1601, 64, 3), {
            token: ownerToken,
            contentType: 'image/jpeg',
          }),
        )
      ).status,
    ).toBe(400)
    expect(
      (
        await postPicture(
          makePictureUploadRequest(await makePng(15, 64, 4), {
            token: ownerToken,
            contentType: 'image/png',
          }),
        )
      ).status,
    ).toBe(400)

    // Animated PNG -> 400 invalid
    const acTl = Buffer.alloc(8)
    acTl.writeUInt32BE(2, 0)
    const apng = Buffer.concat([
      validPng.subarray(0, validPng.length - 12),
      pngChunk('acTL', acTl),
      validPng.subarray(validPng.length - 12),
    ])
    expect(
      (
        await postPicture(
          makePictureUploadRequest(apng, { token: ownerToken, contentType: 'image/png' }),
        )
      ).status,
    ).toBe(400)

    // Truncated JPEG -> 400 invalid
    expect(
      (
        await postPicture(
          makePictureUploadRequest(validJpg.subarray(0, validJpg.length - 8), {
            token: ownerToken,
            contentType: 'image/jpeg',
          }),
        )
      ).status,
    ).toBe(400)

    // Trailing bytes after JPEG EOI -> 400 invalid
    expect(
      (
        await postPicture(
          makePictureUploadRequest(Buffer.concat([validJpg, Buffer.from('junk')]), {
            token: ownerToken,
            contentType: 'image/jpeg',
          }),
        )
      ).status,
    ).toBe(400)

    // EXIF with GPS place -> 400 invalid
    const exifJpg = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .withExif({ IFD3: { GPSLatitudeRef: 'N', GPSLongitudeRef: 'E' } })
      .jpeg({ quality: 80 })
      .toBuffer()
    expect(
      (
        await postPicture(
          makePictureUploadRequest(exifJpg, { token: ownerToken, contentType: 'image/jpeg' }),
        )
      ).status,
    ).toBe(400)

    // Decompression bomb PNG -> 400 invalid
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(40000, 0)
    ihdr.writeUInt32BE(40000, 4)
    ihdr[8] = 8
    const bombPng = Buffer.concat([
      sig,
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', deflateSync(Buffer.alloc(32))),
      pngChunk('IEND', Buffer.alloc(0)),
    ])
    expect(
      (
        await postPicture(
          makePictureUploadRequest(bombPng, { token: ownerToken, contentType: 'image/png' }),
        )
      ).status,
    ).toBe(400)

    // None of the rejected uploads stored any files or DB rows.
    expect(privateBucket.objects.size).toBe(0)
    expect(cdnBucket.objects.size).toBe(0)
    expect(await prisma.marketPicture.count()).toBe(0)

    // Valid upload -> 201, stored in private bucket only (not CDN yet).
    const ok1Res = await postPicture(
      makePictureUploadRequest(validJpg, { token: ownerToken, contentType: 'image/jpeg' }),
    )
    expect(ok1Res.status).toBe(201)
    const ok1Body = await ok1Res.json()
    const expectedSha = createHash('sha256').update(validJpg).digest('hex')
    expect(ok1Body.picture).toEqual({
      id: `custom-${expectedSha}`,
      url: expect.stringMatching(/^https:\/\/dl\.keytao\.rea\.ink\/market\/pictures\/[0-9a-f-]{36}\.jpg$/),
      previewUrl: expect.stringMatching(
        /^https:\/\/dl\.keytao\.rea\.ink\/market\/pictures\/[0-9a-f-]{36}-480\.jpg$/,
      ),
      bytes: validJpg.byteLength,
      width: 800,
      height: 600,
    })
    expect(privateBucket.objects.size).toBe(2)
    expect(cdnBucket.objects.size).toBe(0)

    // Retry same bytes while unused -> 200 with exact same URLs, no extra files created.
    const retryRes = await postPicture(
      makePictureUploadRequest(validJpg, { token: ownerToken, contentType: 'image/jpeg' }),
    )
    expect(retryRes.status).toBe(200)
    expect(await retryRes.json()).toEqual(ok1Body)
    expect(privateBucket.objects.size).toBe(2)
    expect(await prisma.marketPicture.count()).toBe(1)

    // Upload 11 more distinct unused pictures (total 12 -> all 201).
    for (let i = 2; i <= MARKET_PICTURE_MAX_UNUSED_PER_USER; i++) {
      const picBuf = await makePng(32 + i, 32, i)
      const res = await postPicture(
        makePictureUploadRequest(picBuf, { token: ownerToken, contentType: 'image/png' }),
      )
      expect(res.status).toBe(201)
    }
    expect(await prisma.marketPicture.count({ where: { userId: owner.id, itemId: null } })).toBe(
      MARKET_PICTURE_MAX_UNUSED_PER_USER,
    )

    // 13th distinct unused picture -> 409 limit_reached with exact Chinese message.
    const thirteenth = await postPicture(
      makePictureUploadRequest(await makePng(99, 99, 99), {
        token: ownerToken,
        contentType: 'image/png',
      }),
    )
    expect(thirteenth.status).toBe(409)
    expect(await thirteenth.json()).toEqual({
      error: '上传的图片太多了，请一小时后再试',
      code: 'limit_reached',
    })

    // Retrying one of the 12 existing unused pictures still succeeds with 200!
    const retryAtLimit = await postPicture(
      makePictureUploadRequest(validJpg, { token: ownerToken, contentType: 'image/jpeg' }),
    )
    expect(retryAtLimit.status).toBe(200)
    expect((await retryAtLimit.json()).picture.url).toBe(ok1Body.picture.url)

    // Progressive JPEG and EXIF Orientation metadata are refused with 400 invalid.
    const progJpg = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 20, g: 30, b: 40 } },
    })
      .jpeg({ quality: 80, progressive: true })
      .toBuffer()
    const progRes = await postPicture(
      makePictureUploadRequest(progJpg, { token: otherToken, contentType: 'image/jpeg' }),
    )
    expect(progRes.status).toBe(400)
    expect((await progRes.json()).code).toBe('invalid')

    const orientJpg = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 20, g: 30, b: 40 } },
    })
      .withExif({ IFD0: { Orientation: '6' } })
      .jpeg({ quality: 80, progressive: false })
      .toBuffer()
    const orientRes = await postPicture(
      makePictureUploadRequest(orientJpg, { token: otherToken, contentType: 'image/jpeg' }),
    )
    expect(orientRes.status).toBe(400)
    expect((await orientRes.json()).code).toBe('invalid')

    // Rate limit 60/hour -> 429 rate_limited with Retry-After header.
    await prisma.rateLimitBucket.upsert({
      where: { key: `market:picture:user:${other.id}` },
      update: { windowStart: new Date(), count: MARKET_PICTURE_UPLOAD_RATE_LIMIT },
      create: {
        key: `market:picture:user:${other.id}`,
        windowStart: new Date(),
        count: MARKET_PICTURE_UPLOAD_RATE_LIMIT,
      },
    })
    const limited = await postPicture(
      makePictureUploadRequest(validJpg, { token: otherToken, contentType: 'image/jpeg' }),
    )
    expect(limited.status).toBe(429)
    expect((await limited.json()).code).toBe('rate_limited')
    const retryAfter = Number(limited.headers.get('retry-after'))
    expect(Number.isInteger(retryAfter) && retryAfter > 0).toBe(true)
  })

  it('tracks full picture lifecycle: publish, rename, hide, show, delete, user deletion, failed publish, 1-hour GC, and two-user isolation', async () => {
    const jpg1 = await makeJpeg(600, 400, 10)
    const png2 = await makePng(200, 200, 20)

    const up1 = await (
      await postPicture(
        makePictureUploadRequest(jpg1, { token: ownerToken, contentType: 'image/jpeg' }),
      )
    ).json()
    const up2 = await (
      await postPicture(
        makePictureUploadRequest(png2, { token: ownerToken, contentType: 'image/png' }),
      )
    ).json()

    // Publishing a theme referencing an unuploaded custom id returns 409 picture_missing.
    const missingPicId = `custom-${'f'.repeat(64)}`
    const missingRes = await postItem(
      makeJsonRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '缺图主题',
          content: themeWithPictures('missing', [missingPicId]),
        }),
      }),
    )
    expect(missingRes.status).toBe(409)
    expect((await missingRes.json()).code).toBe('picture_missing')
    expect(cdnBucket.objects.size).toBe(0)

    // 1. PUBLISH: both full and preview files go to CDN before item becomes visible.
    const pubRes = await postItem(
      makeJsonRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '带图主题',
          description: '两张背景图',
          content: themeWithPictures('life', [up1.picture.id, up2.picture.id]),
        }),
      }),
    )
    expect(pubRes.status).toBe(201)
    const published = (await pubRes.json()).item
    expect(published.pictures).toEqual([up1.picture, up2.picture])

    const picRows = await prisma.marketPicture.findMany({
      where: { itemId: published.id },
      orderBy: [{ createAt: 'asc' }, { id: 'asc' }],
    })
    expect(picRows).toHaveLength(2)
    for (const row of picRows) {
      expect(row.inPublic).toBe(true)
      expect(privateBucket.objects.has(row.storageKey)).toBe(true)
      expect(privateBucket.objects.has(row.previewKey)).toBe(true)
      expect(cdnBucket.objects.has(row.storageKey)).toBe(true)
      expect(cdnBucket.objects.has(row.previewKey)).toBe(true)
    }

    // CDN serves picture inline with correct headers.
    const cdnPicRes = await fetch(up1.picture.previewUrl)
    expect(cdnPicRes.status).toBe(200)
    expect(cdnPicRes.headers.get('Content-Type')).toBe('image/jpeg')
    expect(cdnPicRes.headers.get('Content-Disposition')).toBe('inline')
    expect(cdnPicRes.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(cdnPicRes.headers.get('Cache-Control')).toBe('public, max-age=3600, s-maxage=3600')

    // Public list, own list, and admin list all include pictures.
    const publicList = await (await listItems(makeJsonRequest('http://localhost/api/market/items?kind=theme'))).json()
    expect(publicList.items[0].pictures).toEqual([up1.picture, up2.picture])
    setAuth(ownerToken)
    const ownList = await (await listMine(makeJsonRequest('http://localhost/api/market/mine', { token: ownerToken }))).json()
    expect(ownList.items[0].pictures).toEqual([up1.picture, up2.picture])
    const admList = await (await adminList(makeJsonRequest('http://localhost/api/admin/market?filter=all', { token: adminToken }))).json()
    expect(admList.items[0].pictures).toEqual([up1.picture, up2.picture])

    // 2. RENAME (PATCH): content & hash change, but picture links and files stay untouched!
    const patchRes = await patchItem(
      makeJsonRequest(`http://localhost/api/market/items/${published.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: JSON.stringify({ name: '改名带图主题' }),
      }),
      { params: Promise.resolve({ id: published.id }) },
    )
    expect(patchRes.status).toBe(200)
    const renamed = (await patchRes.json()).item
    expect(renamed.contentHash).not.toBe(published.contentHash)
    expect(renamed.pictures).toEqual([up1.picture, up2.picture])
    for (const row of picRows) {
      expect(cdnBucket.objects.has(row.storageKey)).toBe(true)
      expect(cdnBucket.objects.has(row.previewKey)).toBe(true)
    }

    // 3. HIDE: both picture files unpublished from CDN (kept in private), URLs omitted on own & admin.
    const hideRes = await adminModerate(
      makeJsonRequest(`http://localhost/api/admin/market/${published.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: '违规图片' }),
      }),
      { params: Promise.resolve({ id: published.id }) },
    )
    expect(hideRes.status).toBe(200)
    const hidden = (await hideRes.json()).item
    expect(hidden.status).toBe('HIDDEN')
    expect(hidden.pictures).toEqual([
      { id: up1.picture.id, bytes: up1.picture.bytes, width: 600, height: 400 },
      { id: up2.picture.id, bytes: up2.picture.bytes, width: 200, height: 200 },
    ])
    for (const row of picRows) {
      expect(cdnBucket.objects.has(row.storageKey)).toBe(false)
      expect(cdnBucket.objects.has(row.previewKey)).toBe(false)
      expect(privateBucket.objects.has(row.storageKey)).toBe(true)
      expect(privateBucket.objects.has(row.previewKey)).toBe(true)
    }
    const ownHidden = await (
      await getItem(makeJsonRequest(`http://localhost/api/market/items/${published.id}`, { token: ownerToken }), {
        params: Promise.resolve({ id: published.id }),
      })
    ).json()
    expect(ownHidden.item.pictures[0].url).toBeUndefined()
    expect(ownHidden.item.pictures[0].previewUrl).toBeUndefined()

    // 4. SHOW: both picture files republished to CDN, URLs restored.
    const showRes = await adminModerate(
      makeJsonRequest(`http://localhost/api/admin/market/${published.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'show' }),
      }),
      { params: Promise.resolve({ id: published.id }) },
    )
    expect(showRes.status).toBe(200)
    const shown = (await showRes.json()).item
    expect(shown.status).toBe('PUBLISHED')
    expect(shown.pictures).toEqual([up1.picture, up2.picture])
    for (const row of picRows) {
      expect(cdnBucket.objects.has(row.storageKey)).toBe(true)
      expect(cdnBucket.objects.has(row.previewKey)).toBe(true)
    }

    // 5. DELETE: both picture files deleted from BOTH CDN and private, DB rows gone.
    const delRes = await deleteItem(
      makeJsonRequest(`http://localhost/api/market/items/${published.id}`, {
        method: 'DELETE',
        token: ownerToken,
      }),
      { params: Promise.resolve({ id: published.id }) },
    )
    expect(delRes.status).toBe(204)
    for (const row of picRows) {
      expect(cdnBucket.objects.has(row.storageKey)).toBe(false)
      expect(cdnBucket.objects.has(row.previewKey)).toBe(false)
      expect(privateBucket.objects.has(row.storageKey)).toBe(false)
      expect(privateBucket.objects.has(row.previewKey)).toBe(false)
      expect(await prisma.marketPicture.findUnique({ where: { id: row.id } })).toBeNull()
    }
    expect(
      callLog.some((c) => c.bucket === 'cdn' && c.op === 'delete' && c.key === picRows[0].storageKey),
    ).toBe(true)

    // 6. FAILED PUBLISH: store error on 2nd picture leaves NOTHING public in CDN.
    const f1 = await (
      await postPicture(
        makePictureUploadRequest(await makeJpeg(100, 100, 31), {
          token: ownerToken,
          contentType: 'image/jpeg',
        }),
      )
    ).json()
    const f2 = await (
      await postPicture(
        makePictureUploadRequest(await makePng(100, 100, 32), {
          token: ownerToken,
          contentType: 'image/png',
        }),
      )
    ).json()

    let publishCalls = 0
    storageFault = (url) => {
      if (url.pathname.startsWith('/internal/publish/')) {
        publishCalls += 1
        // 1 = json, 2 = f1 full, 3 = f1 preview, 4 = f2 full -> fail on 4th publish call!
        if (publishCalls === 4) {
          return new Response('boom', { status: 502 })
        }
      }
      return null
    }
    const failPubRes = await postItem(
      makeJsonRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '发布失败主题',
          content: themeWithPictures('failpub', [f1.picture.id, f2.picture.id]),
        }),
      }),
    )
    expect(failPubRes.status).toBe(503)
    storageFault = null
    // Theme JSON file is demoted off public CDN immediately; unused user pictures stay untouched until 1 hour.
    expect([...cdnBucket.objects.keys()].filter((k) => k.endsWith('.json'))).toEqual([])
    // Both pictures are still alive in private bucket for the user to retry!
    const afterFailPics = await prisma.marketPicture.findMany({
      where: { userId: owner.id, itemId: null },
    })
    expect(afterFailPics).toHaveLength(2)
    // Running GC right away leaves fresh unused user pictures alone until they expire after 1 hour.
    await collectMarketFileGarbage()
    expect(await prisma.marketPicture.count({ where: { userId: owner.id, itemId: null } })).toBe(2)

    // 7. GARBAGE AFTER ONE HOUR: fresh unused stays, >1 hour old deleted (both files + DB row from both buckets).
    const [picFresh, picExpired] = afterFailPics
    await prisma.marketPicture.update({
      where: { id: picExpired.id },
      data: { createAt: new Date(Date.now() - MARKET_PICTURE_ORPHAN_RETENTION_MS - 5_000) },
    })
    await collectMarketFileGarbage()
    expect(await prisma.marketPicture.findUnique({ where: { id: picExpired.id } })).toBeNull()
    expect(cdnBucket.objects.has(picExpired.storageKey)).toBe(false)
    expect(cdnBucket.objects.has(picExpired.previewKey)).toBe(false)
    expect(privateBucket.objects.has(picExpired.storageKey)).toBe(false)
    expect(privateBucket.objects.has(picExpired.previewKey)).toBe(false)
    expect(await prisma.marketPicture.findUnique({ where: { id: picFresh.id } })).not.toBeNull()
    expect(privateBucket.objects.has(picFresh.storageKey)).toBe(true)
    expect(privateBucket.objects.has(picFresh.previewKey)).toBe(true)

    // Clean up picFresh by aging it too so next section starts clean.
    await prisma.marketPicture.update({
      where: { id: picFresh.id },
      data: { createAt: new Date(Date.now() - MARKET_PICTURE_ORPHAN_RETENTION_MS - 5_000) },
    })
    await collectMarketFileGarbage()
    expect(await prisma.marketPicture.count()).toBe(0)
    expect(cdnBucket.objects.size).toBe(0)

    // 8. TWO USERS WITH SAME BYTES DO NOT TOUCH EACH OTHER + 9. USER DELETION.
    const sharedBytes = await makeJpeg(240, 180, 77)
    const userAPic = (
      await (
        await postPicture(
          makePictureUploadRequest(sharedBytes, { token: ownerToken, contentType: 'image/jpeg' }),
        )
      ).json()
    ).picture
    const userBPic = (
      await (
        await postPicture(
          makePictureUploadRequest(sharedBytes, { token: otherToken, contentType: 'image/jpeg' }),
        )
      ).json()
    ).picture
    expect(userAPic.id).toBe(userBPic.id)
    expect(userAPic.url).not.toBe(userBPic.url)
    expect(userAPic.previewUrl).not.toBe(userBPic.previewUrl)

    const itemA = (
      await (
        await postItem(
          makeJsonRequest('http://localhost/api/market/items', {
            method: 'POST',
            token: ownerToken,
            body: JSON.stringify({
              kind: 'theme',
              name: '用户A主题',
              content: themeWithPictures('usera', [userAPic.id]),
            }),
          }),
        )
      ).json()
    ).item
    const itemB = (
      await (
        await postItem(
          makeJsonRequest('http://localhost/api/market/items', {
            method: 'POST',
            token: otherToken,
            body: JSON.stringify({
              kind: 'theme',
              name: '用户B主题',
              content: themeWithPictures('userb', [userBPic.id]),
            }),
          }),
        )
      ).json()
    ).item

    const picRowA = await prisma.marketPicture.findFirstOrThrow({ where: { itemId: itemA.id } })
    const picRowB = await prisma.marketPicture.findFirstOrThrow({ where: { itemId: itemB.id } })

    // Deleting User A deletes User A's item (ON DELETE CASCADE) and sets itemId=null on picRowA (ON DELETE SET NULL).
    // GC then removes User A's picture files + row while User B's files remain untouched in CDN & private!
    await prisma.user.delete({ where: { id: owner.id } })
    const orphanedA = await prisma.marketPicture.findUniqueOrThrow({ where: { id: picRowA.id } })
    expect(orphanedA.itemId).toBeNull()
    expect(orphanedA.userId).toBeNull()
    expect(orphanedA.inPublic).toBe(true)

    await collectMarketFileGarbage()
    expect(await prisma.marketPicture.findUnique({ where: { id: picRowA.id } })).toBeNull()
    expect(cdnBucket.objects.has(picRowA.storageKey)).toBe(false)
    expect(cdnBucket.objects.has(picRowA.previewKey)).toBe(false)
    expect(privateBucket.objects.has(picRowA.storageKey)).toBe(false)
    expect(privateBucket.objects.has(picRowA.previewKey)).toBe(false)

    // User B is completely untouched!
    expect(await prisma.marketPicture.findUnique({ where: { id: picRowB.id } })).not.toBeNull()
    expect(cdnBucket.objects.has(picRowB.storageKey)).toBe(true)
    expect(cdnBucket.objects.has(picRowB.previewKey)).toBe(true)
    expect(privateBucket.objects.has(picRowB.storageKey)).toBe(true)
    expect(privateBucket.objects.has(picRowB.previewKey)).toBe(true)
    expect((await fetch(userBPic.url)).status).toBe(200)
  })

  it('failed publish on 30-item limit leaves nothing in public CDN and themes without pictures omit pictures field', async () => {
    // Theme without custom pictures omits `pictures` field (backward compatibility for alpha.5/alpha.6).
    const plainRes = await postItem(
      makeJsonRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '纯色主题',
          content: JSON.stringify({
            version: 3,
            meta: { id: 'my.plain-theme' },
            light: { pc: { panel: { background: '#FFFFFF', backgroundImage: 'ink-mist' } } },
          }),
        }),
      }),
    )
    expect(plainRes.status).toBe(201)
    const plainItem = (await plainRes.json()).item
    expect('pictures' in plainItem).toBe(false)

    // Fill owner to MARKET_ITEM_LIMIT items so the next publish fails with 409 limit_reached.
    const pic = (
      await (
        await postPicture(
          makePictureUploadRequest(await makePng(48, 48, 5), {
            token: ownerToken,
            contentType: 'image/png',
          }),
        )
      ).json()
    ).picture

    await prisma.marketItem.createMany({
      data: Array.from({ length: MARKET_ITEM_LIMIT - 1 }, (_, i) => ({
        id: `fill_${i}`,
        userId: owner.id,
        kind: 'theme' as const,
        name: `填充${i}`,
        formatVersion: 3,
        content: '{}',
        contentHash: String(i).padStart(64, '0'),
        contentBytes: 2,
        status: 'PUBLISHED' as const,
      })),
    })

    const limitRes = await postItem(
      makeJsonRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '超限带图主题',
          content: themeWithPictures('overlimit', [pic.id]),
        }),
      }),
    )
    expect(limitRes.status).toBe(409)
    expect((await limitRes.json()).code).toBe('limit_reached')
    // Only plainItem's json file is in CDN; the rejected picture is NOT in CDN.
    const picRow = await prisma.marketPicture.findFirstOrThrow({ where: { userId: owner.id } })
    expect(cdnBucket.objects.has(picRow.storageKey)).toBe(false)
    expect(cdnBucket.objects.has(picRow.previewKey)).toBe(false)
  })

  it('Blocker 1A: candidate lookup enforces 59-minute age window and retry upload creates a fresh row', async () => {
    const fiftyNineMinMs = 59 * 60 * 1000

    const bytesA = await makeJpeg(120, 90, 41)
    const upA = await postPicture(
      makePictureUploadRequest(bytesA, { token: ownerToken, contentType: 'image/jpeg' }),
    )
    expect(upA.status).toBe(201)
    const picA = (await upA.json()).picture
    const rowA = await prisma.marketPicture.findFirstOrThrow({ where: { userId: owner.id } })
    await prisma.marketPicture.update({
      where: { id: rowA.id },
      data: { createAt: new Date(Date.now() - fiftyNineMinMs - 5_000) },
    })

    const expiredPubRes = await postItem(
      makeJsonRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '过期图片主题',
          content: themeWithPictures('b1-expired', [picA.id]),
        }),
      }),
    )
    expect(expiredPubRes.status).toBe(409)
    expect((await expiredPubRes.json()).code).toBe('picture_missing')

    // Re-upload same bytes -> must return 201 (fresh row) so retry publish succeeds.
    const reupA = await postPicture(
      makePictureUploadRequest(bytesA, { token: ownerToken, contentType: 'image/jpeg' }),
    )
    expect(reupA.status).toBe(201)
    const freshPicA = (await reupA.json()).picture
    expect(freshPicA.url).not.toBe(picA.url)

    const retryPubRes = await postItem(
      makeJsonRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '重传图片主题',
          content: themeWithPictures('b1-reup', [freshPicA.id]),
        }),
      }),
    )
    expect(retryPubRes.status).toBe(201)
  })

  it('Blocker 1B: committing FOR UPDATE enforces 59-minute age window against concurrent GC delete', async () => {
    const p1Res = await postPicture(
      makePictureUploadRequest(await makeJpeg(100, 80, 42), {
        token: ownerToken,
        contentType: 'image/jpeg',
      }),
    )
    const p2Res = await postPicture(
      makePictureUploadRequest(await makeJpeg(100, 80, 43), {
        token: ownerToken,
        contentType: 'image/jpeg',
      }),
    )
    const pic1 = (await p1Res.json()).picture
    const pic2 = (await p2Res.json()).picture
    const row1 = await prisma.marketPicture.findFirstOrThrow({
      where: { userId: owner.id, itemId: null, sha256: pic1.id.slice('custom-'.length) },
    })

    const publishP2Started = makeDeferred()
    const releasePublishP2 = makeDeferred()
    const gcDeleteStarted = makeDeferred()
    const releaseGcDelete = makeDeferred()
    let publishCount = 0
    let pausedGcDelete = false

    fetchHook = async (url, _req, next) => {
      if (url.pathname.startsWith('/internal/publish/')) {
        publishCount += 1
        // 1=json, 2=p1.storageKey, 3=p1.previewKey, 4=p2.storageKey (p1's lock is already released)
        if (publishCount === 4) {
          const resp = await next()
          publishP2Started.resolve()
          await releasePublishP2.promise
          return resp
        }
      }
      if (!pausedGcDelete && url.pathname.startsWith('/internal/delete/')) {
        pausedGcDelete = true
        gcDeleteStarted.resolve()
        await releaseGcDelete.promise
        return await next()
      }
      if (pausedGcDelete && url.pathname.startsWith('/internal/unpublish/')) {
        // Publish transaction rolled back and entered rollback cleanup; let GC finish deleteObject.
        releaseGcDelete.resolve()
      }
      return await next()
    }

    const racePublishPromise = runWithAuth(ownerToken, () =>
      postItem(
        makeJsonRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: JSON.stringify({
            kind: 'theme',
            name: '并发GC过期主题',
            content: themeWithPictures('b1-race', [pic1.id, pic2.id]),
          }),
        }),
      ),
    )

    await publishP2Started.promise
    await prisma.marketPicture.update({
      where: { id: row1.id },
      data: { createAt: new Date(Date.now() - MARKET_PICTURE_ORPHAN_RETENTION_MS - 5_000) },
    })

    const gcPromise = collectMarketFileGarbage()
    await gcDeleteStarted.promise

    releasePublishP2.resolve()
    const racePublishRes = await racePublishPromise

    releaseGcDelete.resolve()
    await gcPromise
    fetchHook = null

    expect(racePublishRes.status).toBe(409)
    expect((await racePublishRes.json()).code).toBe('picture_missing')
    // Theme JSON was demoted and expired row1 was deleted from both buckets; fresh unused pic2 stays untouched.
    expect([...cdnBucket.objects.keys()].filter((k) => k.endsWith('.json'))).toEqual([])
    expect(cdnBucket.objects.has(row1.storageKey)).toBe(false)
    expect(cdnBucket.objects.has(row1.previewKey)).toBe(false)
    expect(privateBucket.objects.has(row1.storageKey)).toBe(false)
    expect(privateBucket.objects.has(row1.previewKey)).toBe(false)
    const row2 = await prisma.marketPicture.findFirstOrThrow({
      where: { userId: owner.id, itemId: null, sha256: pic2.id.slice('custom-'.length) },
    })
    expect(privateBucket.objects.has(row2.storageKey)).toBe(true)
    expect(privateBucket.objects.has(row2.previewKey)).toBe(true)

    const liveItems = await prisma.marketItem.findMany({
      where: { status: 'PUBLISHED' },
      include: { pictures: true },
    })
    expect(liveItems).toHaveLength(0)
  })

  it('Blocker 2A: post-commit sync heals CDN when concurrent demote removes picture 1 before commit', async () => {
    const up1 = (
      await (
        await postPicture(
          makePictureUploadRequest(await makeJpeg(160, 120, 51), {
            token: ownerToken,
            contentType: 'image/jpeg',
          }),
        )
      ).json()
    ).picture
    const up2 = (
      await (
        await postPicture(
          makePictureUploadRequest(await makeJpeg(160, 120, 53), {
            token: ownerToken,
            contentType: 'image/jpeg',
          }),
        )
      ).json()
    ).picture
    const row1 = await prisma.marketPicture.findFirstOrThrow({
      where: { userId: owner.id, itemId: null, sha256: up1.id.slice('custom-'.length) },
    })

    const publishP2Started = makeDeferred()
    const releasePublishP2 = makeDeferred()
    let pubCalls = 0
    fetchHook = async (url, _req, next) => {
      if (url.pathname.startsWith('/internal/publish/')) {
        pubCalls += 1
        // 1=json, 2=p1.storageKey, 3=p1.previewKey, 4=p2.storageKey (p1's lock is already released)
        if (pubCalls === 4) {
          const resp = await next()
          publishP2Started.resolve()
          await releasePublishP2.promise
          return resp
        }
      }
      return await next()
    }

    const createPromiseA = runWithAuth(ownerToken, () =>
      postItem(
        makeJsonRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: JSON.stringify({
            kind: 'theme',
            name: '并发下架恢复主题A',
            content: themeWithPictures('b2-a', [up1.id, up2.id]),
          }),
        }),
      ),
    )

    await publishP2Started.promise
    // Even with inPublic=true on a fresh unused user picture, GC leaves it untouched until 60 minutes.
    await prisma.marketPicture.update({ where: { id: row1.id }, data: { inPublic: true } })
    await collectMarketFileGarbage()
    expect(cdnBucket.objects.has(row1.storageKey)).toBe(true)
    expect(cdnBucket.objects.has(row1.previewKey)).toBe(true)

    releasePublishP2.resolve()
    const resA = await createPromiseA
    fetchHook = null

    expect(resA.status).toBe(201)
    expect(cdnBucket.objects.has(row1.storageKey)).toBe(true)
    expect(cdnBucket.objects.has(row1.previewKey)).toBe(true)
    expect((await fetch(up1.url)).status).toBe(200)
    expect((await fetch(up1.previewUrl)).status).toBe(200)
  })

  it('Blocker 2B: GC repairs published item whose picture is missing in CDN when post-commit sync fails', async () => {
    const up1 = (
      await (
        await postPicture(
          makePictureUploadRequest(await makeJpeg(160, 120, 52), {
            token: ownerToken,
            contentType: 'image/jpeg',
          }),
        )
      ).json()
    ).picture
    const up2 = (
      await (
        await postPicture(
          makePictureUploadRequest(await makeJpeg(160, 120, 54), {
            token: ownerToken,
            contentType: 'image/jpeg',
          }),
        )
      ).json()
    ).picture
    const row1 = await prisma.marketPicture.findFirstOrThrow({
      where: { userId: owner.id, itemId: null, sha256: up1.id.slice('custom-'.length) },
    })

    const publishP2Started = makeDeferred()
    const releasePublishP2 = makeDeferred()
    let pubCalls = 0
    let failPostCommitPublish = false
    fetchHook = async (url, _req, next) => {
      if (url.pathname.startsWith('/internal/publish/')) {
        if (failPostCommitPublish) {
          return new Response('transient store outage', { status: 502 })
        }
        pubCalls += 1
        // 1=json, 2=p1.storageKey, 3=p1.previewKey, 4=p2.storageKey, 5=p2.previewKey
        if (pubCalls === 5) {
          const resp = await next()
          publishP2Started.resolve()
          await releasePublishP2.promise
          return resp
        }
      }
      return await next()
    }

    const createPromiseB = runWithAuth(ownerToken, () =>
      postItem(
        makeJsonRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: JSON.stringify({
            kind: 'theme',
            name: '同步失败自愈主题B',
            content: themeWithPictures('b2-b', [up1.id, up2.id]),
          }),
        }),
      ),
    )

    await publishP2Started.promise
    await prisma.marketPicture.update({ where: { id: row1.id }, data: { inPublic: true } })
    await collectMarketFileGarbage()
    expect(cdnBucket.objects.has(row1.storageKey)).toBe(true)
    expect(cdnBucket.objects.has(row1.previewKey)).toBe(true)

    // Break publishObject so post-commit syncMarketItemFileLocation fails transiently.
    failPostCommitPublish = true
    releasePublishP2.resolve()
    const resB = await createPromiseB
    fetchHook = null

    expect(resB.status).toBe(201)
    // Store recovers -> GC must repair the published item whose picture is missing from CDN!
    await collectMarketFileGarbage()
    expect(cdnBucket.objects.has(row1.storageKey)).toBe(true)
    expect(cdnBucket.objects.has(row1.previewKey)).toBe(true)
    expect((await fetch(up1.url)).status).toBe(200)
    expect((await fetch(up1.previewUrl)).status).toBe(200)
    const healedRow1 = await prisma.marketPicture.findUniqueOrThrow({ where: { id: row1.id } })
    expect(healedRow1.inPublic).toBe(true)
  })

  it('Important 1: aborted upload stores nothing in DB or R2 (both queued and during R2 upload)', async () => {
    const realJpg = await makeJpeg(64, 64, 61)

    // 1A: Aborted while waiting in decode queue -> rejects immediately before holder finishes, nothing stored.
    const holderEntered = makeDeferred()
    const releaseHolder = makeDeferred()
    const holder = runQueuedPictureDecode(async () => {
      holderEntered.resolve()
      await releaseHolder.promise
    })
    await holderEntered.promise

    try {
      const abortCtrl = new AbortController()
      const queuedUploadPromise = runWithAuth(ownerToken, () =>
        postPicture(
          makePictureUploadRequest(realJpg, {
            token: ownerToken,
            contentType: 'image/jpeg',
            signal: abortCtrl.signal,
          }),
        ),
      )
      abortCtrl.abort()

      const abortedRes = await queuedUploadPromise
      expect(abortedRes.status).toBe(499)
      expect(await prisma.marketPicture.count()).toBe(0)
      expect(privateBucket.objects.size).toBe(0)
      expect(cdnBucket.objects.size).toBe(0)
    } finally {
      releaseHolder.resolve()
      await holder
    }

    // 1B: Aborted while R2 putObject is in flight -> cleans up staging row and objects.
    const putStarted = makeDeferred()
    const releasePut = makeDeferred()
    let pausedPut = false
    fetchHook = async (url, _req, next) => {
      if (!pausedPut && url.pathname.startsWith('/u/')) {
        pausedPut = true
        const resp = await next()
        putStarted.resolve()
        await releasePut.promise
        return resp
      }
      return await next()
    }
    const abortDuringPut = new AbortController()
    const putAbortPromise = runWithAuth(ownerToken, () =>
      postPicture(
        makePictureUploadRequest(realJpg, {
          token: ownerToken,
          contentType: 'image/jpeg',
          signal: abortDuringPut.signal,
        }),
      ),
    )
    await putStarted.promise
    abortDuringPut.abort()
    releasePut.resolve()
    const putAbortRes = await putAbortPromise
    fetchHook = null

    expect(putAbortRes.status).toBe(499)
    expect(await prisma.marketPicture.count()).toBe(0)
    expect(privateBucket.objects.size).toBe(0)
    expect(cdnBucket.objects.size).toBe(0)
  })

  it('Important 2: transparent PNG gets palette -480.png preview and opaque RGBA PNG gets -480.jpg', async () => {
    const transparentPng = await makePng(600, 400, 62, 0.5)
    const transRes = await postPicture(
      makePictureUploadRequest(transparentPng, { token: ownerToken, contentType: 'image/png' }),
    )
    expect(transRes.status).toBe(201)
    const transPic = (await transRes.json()).picture
    expect(transPic.url).toMatch(/^https:\/\/dl\.keytao\.rea\.ink\/market\/pictures\/[0-9a-f-]{36}\.png$/)
    expect(transPic.previewUrl).toMatch(
      /^https:\/\/dl\.keytao\.rea\.ink\/market\/pictures\/[0-9a-f-]{36}-480\.png$/,
    )

    const opaqueRgbaPng = await makePng(600, 400, 63, 1.0)
    const opaqueRes = await postPicture(
      makePictureUploadRequest(opaqueRgbaPng, { token: ownerToken, contentType: 'image/png' }),
    )
    expect(opaqueRes.status).toBe(201)
    const opaquePic = (await opaqueRes.json()).picture
    expect(opaquePic.previewUrl).toMatch(
      /^https:\/\/dl\.keytao\.rea\.ink\/market\/pictures\/[0-9a-f-]{36}-480\.jpg$/,
    )

    const pubRes = await postItem(
      makeJsonRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '透明预览图主题',
          content: themeWithPictures('imp2', [transPic.id, opaquePic.id]),
        }),
      }),
    )
    expect(pubRes.status).toBe(201)

    const cdnPngPrev = await fetch(transPic.previewUrl)
    expect(cdnPngPrev.status).toBe(200)
    expect(cdnPngPrev.headers.get('Content-Type')).toBe('image/png')
    expect(cdnPngPrev.headers.get('Content-Disposition')).toBe('inline')
    expect(cdnPngPrev.headers.get('X-Content-Type-Options')).toBe('nosniff')
    const pngPrevBuf = Buffer.from(await cdnPngPrev.arrayBuffer())
    expect((await sharp(pngPrevBuf).stats()).isOpaque).toBe(false)

    const cdnJpgPrev = await fetch(opaquePic.previewUrl)
    expect(cdnJpgPrev.status).toBe(200)
    expect(cdnJpgPrev.headers.get('Content-Type')).toBe('image/jpeg')
  })

  it('Small 1: hide succeeds when a picture object is 404 in both buckets, clears inPublic, and marks reports handled', async () => {
    const s1Pic = (
      await (
        await postPicture(
          makePictureUploadRequest(await makeJpeg(80, 80, 75), {
            token: ownerToken,
            contentType: 'image/jpeg',
          }),
        )
      ).json()
    ).picture
    const s1Item = (
      await (
        await postItem(
          makeJsonRequest('http://localhost/api/market/items', {
            method: 'POST',
            token: ownerToken,
            body: JSON.stringify({
              kind: 'theme',
              name: '对象缺失隐藏主题',
              content: themeWithPictures('small1', [s1Pic.id]),
            }),
          }),
        )
      ).json()
    ).item
    const reportRes = await reportItem(
      makeJsonRequest(`http://localhost/api/market/items/${s1Item.id}/report`, {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.81' },
        body: JSON.stringify({ reason: 'spam', detail: 'Small1测试举报' }),
      }),
      { params: Promise.resolve({ id: s1Item.id }) },
    )
    expect(reportRes.status).toBe(204)

    const s1PicRow = await prisma.marketPicture.findFirstOrThrow({ where: { itemId: s1Item.id } })
    privateBucket.objects.delete(s1PicRow.storageKey)
    cdnBucket.objects.delete(s1PicRow.storageKey)
    privateBucket.objects.delete(s1PicRow.previewKey)
    cdnBucket.objects.delete(s1PicRow.previewKey)

    const hide404Res = await adminModerate(
      makeJsonRequest(`http://localhost/api/admin/market/${s1Item.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: '缺失对象仍可隐藏' }),
      }),
      { params: Promise.resolve({ id: s1Item.id }) },
    )
    expect(hide404Res.status).toBe(200)
    const afterS1File = await prisma.marketFile.findUniqueOrThrow({ where: { itemId: s1Item.id } })
    const afterS1Pic = await prisma.marketPicture.findUniqueOrThrow({ where: { id: s1PicRow.id } })
    expect(afterS1File.inPublic).toBe(false)
    expect(afterS1Pic.inPublic).toBe(false)
    const openReports = await prisma.marketReport.count({
      where: { itemId: s1Item.id, handled: false },
    })
    expect(openReports).toBe(0)
  })

  it('Small 2: foreign user picture rejected, concurrent identical uploads deduplicate, and admin show rollback on 2nd picture', async () => {
    // 2A: Foreign user's uploaded unused picture -> 409 picture_missing, CDN untouched.
    const ownerPic = (
      await (
        await postPicture(
          makePictureUploadRequest(await makeJpeg(80, 80, 71), {
            token: ownerToken,
            contentType: 'image/jpeg',
          }),
        )
      ).json()
    ).picture
    const foreignPubRes = await postItem(
      makeJsonRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: otherToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '盗用他人图片主题',
          content: themeWithPictures('foreign', [ownerPic.id]),
        }),
      }),
    )
    expect(foreignPubRes.status).toBe(409)
    expect((await foreignPubRes.json()).code).toBe('picture_missing')
    expect(cdnBucket.objects.size).toBe(0)

    // 2B: Two concurrent uploads of the exact same bytes -> deterministic gate holds both
    // after PUT before the committing users FOR UPDATE tx -> one 201, one 200, identical URLs, 1 DB row.
    const dupBytes = await makeJpeg(96, 96, 72)
    const bothUploaded = makeDeferred()
    let previewPuts = 0
    fetchHook = async (url, _req, next) => {
      const resp = await next()
      if (url.pathname.startsWith('/u/')) {
        previewPuts += 1
        if (previewPuts === 4) {
          bothUploaded.resolve()
        } else if (previewPuts === 2) {
          await bothUploaded.promise
        }
      }
      return resp
    }
    const [dupRes1, dupRes2] = await Promise.all([
      runWithAuth(otherToken, () =>
        postPicture(
          makePictureUploadRequest(dupBytes, { token: otherToken, contentType: 'image/jpeg' }),
        ),
      ),
      runWithAuth(otherToken, () =>
        postPicture(
          makePictureUploadRequest(dupBytes, { token: otherToken, contentType: 'image/jpeg' }),
        ),
      ),
    ])
    fetchHook = null
    expect([dupRes1.status, dupRes2.status].sort()).toEqual([200, 201])
    const dupBody1 = await dupRes1.json()
    const dupBody2 = await dupRes2.json()
    expect(dupBody1.picture).toEqual(dupBody2.picture)
    const otherPics = await prisma.marketPicture.findMany({ where: { userId: other.id } })
    expect(otherPics).toHaveLength(1)
    expect(privateBucket.objects.has(otherPics[0].storageKey)).toBe(true)
    expect(privateBucket.objects.has(otherPics[0].previewKey)).toBe(true)
    expect(privateBucket.objects.size).toBe(4)

    // 2C: Admin show failing on the 2nd picture rolls back JSON and 1st picture off CDN.
    const showP1 = (
      await (
        await postPicture(
          makePictureUploadRequest(await makeJpeg(100, 100, 73), {
            token: ownerToken,
            contentType: 'image/jpeg',
          }),
        )
      ).json()
    ).picture
    const showP2 = (
      await (
        await postPicture(
          makePictureUploadRequest(await makeJpeg(100, 100, 74), {
            token: ownerToken,
            contentType: 'image/jpeg',
          }),
        )
      ).json()
    ).picture
    const showItem = (
      await (
        await postItem(
          makeJsonRequest('http://localhost/api/market/items', {
            method: 'POST',
            token: ownerToken,
            body: JSON.stringify({
              kind: 'theme',
              name: '恢复上架失败主题',
              content: themeWithPictures('show-fail', [showP1.id, showP2.id]),
            }),
          }),
        )
      ).json()
    ).item

    expect(
      (
        await adminModerate(
          makeJsonRequest(`http://localhost/api/admin/market/${showItem.id}`, {
            method: 'POST',
            token: adminToken,
            body: JSON.stringify({ action: 'hide', note: '先下架' }),
          }),
          { params: Promise.resolve({ id: showItem.id }) },
        )
      ).status,
    ).toBe(200)
    expect(cdnBucket.objects.size).toBe(0)

    let showPubCalls = 0
    fetchHook = async (url, _req, next) => {
      if (url.pathname.startsWith('/internal/publish/')) {
        showPubCalls += 1
        // 1=json, 2=p1.storageKey, 3=p1.previewKey, 4=p2.storageKey -> fail on 2nd picture!
        if (showPubCalls === 4) {
          return new Response('boom', { status: 502 })
        }
      }
      return await next()
    }
    const failedShow = await adminModerate(
      makeJsonRequest(`http://localhost/api/admin/market/${showItem.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'show' }),
      }),
      { params: Promise.resolve({ id: showItem.id }) },
    )
    fetchHook = null
    expect(failedShow.status).toBe(503)
    expect(cdnBucket.objects.size).toBe(0)
    expect((await prisma.marketItem.findUniqueOrThrow({ where: { id: showItem.id } })).status).toBe(
      'HIDDEN',
    )
  })

  it('Proof 1: a stale sync(PUBLISHED) never puts an item back on the CDN after an admin hide', async () => {
    const createRes = await postItem(
      makeJsonRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: 'Proof1纯色主题',
          content: JSON.stringify({
            version: 3,
            meta: { id: 'my.proof1-plain' },
            light: { pc: { panel: { background: '#FFFFFF', backgroundImage: 'ink-mist' } } },
          }),
        }),
      }),
    )
    expect(createRes.status).toBe(201)
    const { item } = await createRes.json()
    const fileRow = await prisma.marketFile.findUniqueOrThrow({ where: { itemId: item.id } })
    expect(fileRow.inPublic).toBe(true)
    expect(cdnBucket.objects.has(fileRow.storageKey)).toBe(true)

    // Hold syncMarketItemFileLocation right after its readItemAssetsTarget transaction commits
    // (seeing status=PUBLISHED), before it acquires the storage key lock.
    const targetReadDone = makeDeferred()
    const releaseStaleSync = makeDeferred()
    const origTx = prisma.$transaction.bind(prisma)
    const txSpy = vi.spyOn(prisma, '$transaction').mockImplementation((async (...args: Parameters<typeof prisma.$transaction>) => {
      txSpy.mockRestore()
      const res = await origTx(...args)
      targetReadDone.resolve()
      await releaseStaleSync.promise
      return res
    }) as typeof prisma.$transaction)

    const staleSyncPromise = syncMarketItemFileLocation(item.id)
    await targetReadDone.promise

    // Admin hides the item cleanly while staleSync is paused.
    const hideRes = await adminModerate(
      makeJsonRequest(`http://localhost/api/admin/market/${item.id}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ action: 'hide', note: 'Proof1下架' }),
      }),
      { params: Promise.resolve({ id: item.id }) },
    )
    expect(hideRes.status).toBe(200)
    expect(cdnBucket.objects.has(fileRow.storageKey)).toBe(false)
    expect((await prisma.marketFile.findUniqueOrThrow({ where: { id: fileRow.id } })).inPublic).toBe(
      false,
    )

    callLog.length = 0
    releaseStaleSync.resolve()
    await staleSyncPromise
    expect(callLog.some((c) => c.bucket === 'cdn' && c.op === 'put')).toBe(false)
    expect((await prisma.marketItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe(
      'HIDDEN',
    )

    await collectMarketFileGarbage()
    expect(cdnBucket.objects.has(fileRow.storageKey)).toBe(false)
    expect((await fetch(item.fileUrl)).status).toBe(404)
    expect((await prisma.marketFile.findUniqueOrThrow({ where: { id: fileRow.id } })).inPublic).toBe(
      false,
    )
  })

  it('Proof 3 (Important 2): user deletion immediately removes published theme picture from CDN even if extra publish fails', async () => {
    const pic = (
      await (
        await postPicture(
          makePictureUploadRequest(await makeJpeg(120, 90, 81), {
            token: ownerToken,
            contentType: 'image/jpeg',
          }),
        )
      ).json()
    ).picture

    let pubCount = 0
    fetchHook = async (url, _req, next) => {
      if (url.pathname.startsWith('/internal/publish/')) {
        pubCount += 1
        // 1=json, 2=pic full, 3=pic preview; any 4th publish (e.g. post-commit sync) fails with 502.
        if (pubCount >= 4) {
          return new Response('transient 502', { status: 502 })
        }
      }
      return await next()
    }
    const pubRes = await postItem(
      makeJsonRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: 'Proof3用户删除主题',
          content: themeWithPictures('proof3', [pic.id]),
        }),
      }),
    )
    fetchHook = null
    expect(pubRes.status).toBe(201)
    const { item } = await pubRes.json()
    const picRow = await prisma.marketPicture.findFirstOrThrow({ where: { itemId: item.id } })

    await prisma.user.delete({ where: { id: owner.id } })
    await collectMarketFileGarbage()

    expect(cdnBucket.objects.has(picRow.storageKey)).toBe(false)
    expect(cdnBucket.objects.has(picRow.previewKey)).toBe(false)
    expect((await fetch(pic.url)).status).toBe(404)
    expect(await prisma.marketPicture.findUnique({ where: { id: picRow.id } })).toBeNull()
    expect(privateBucket.objects.has(picRow.storageKey)).toBe(false)
    expect(privateBucket.objects.has(picRow.previewKey)).toBe(false)
    expect(picRow.inPublic).toBe(true)
  })

  it('Proof 4 (Important 2): scheme commits inPublic=true so 98aef0b-style hide + GC removes hidden scheme from CDN', async () => {
    const zipBytes = Buffer.from('proof4-scheme-zip', 'utf8')
    const zipSha = createHash('sha256').update(zipBytes).digest('hex')
    const pkgRes = await postPackage(
      makeJsonRequest('http://localhost/api/market/packages', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({ size: zipBytes.byteLength, sha256: zipSha }),
      }),
    )
    expect(pkgRes.status).toBe(201)
    const { packageId, uploadUrl, headers } = await pkgRes.json()
    expect((await fetch(uploadUrl, { method: 'PUT', headers, body: zipBytes })).status).toBe(201)

    let pubCount = 0
    fetchHook = async (url, _req, next) => {
      if (url.pathname.startsWith('/internal/publish/')) {
        pubCount += 1
        // 1=pre-commit publish; 2=post-commit sync fails transiently.
        if (pubCount >= 2) {
          return new Response('transient 502', { status: 502 })
        }
      }
      return await next()
    }
    const createRes = await postItem(
      makeJsonRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'scheme',
          name: 'Proof4方案',
          source: 'https://github.com/example/proof4',
          packageId,
          content: JSON.stringify({
            version: 1,
            schemas: [
              {
                id: 'wubi_p4',
                name: '五笔P4',
                version: '1.0',
                authors: ['测试'],
                description: 'Proof4',
                switches: [['中文', '西文']],
                pageSize: 5,
                reverseLookup: ['拼音'],
                dependencies: ['pinyin_simp'],
              },
            ],
            entryCount: 100,
            hasScripts: false,
            files: [{ name: 'wubi_p4.schema.yaml', size: 128 }],
            fileCount: 1,
            totalBytes: 128,
          }),
        }),
      }),
    )
    fetchHook = null
    expect(createRes.status).toBe(201)
    const { item } = await createRes.json()
    const fileRow = await prisma.marketFile.findUniqueOrThrow({ where: { itemId: item.id } })

    // Simulate 98aef0b-style hide (updates market_items.status=HIDDEN without touching market_files.inPublic).
    await prisma.marketItem.update({
      where: { id: item.id },
      data: { status: 'HIDDEN', note: '98aef0b隐藏' },
    })

    await collectMarketFileGarbage()
    expect(cdnBucket.objects.has(fileRow.storageKey)).toBe(false)
    expect((await fetch(item.fileUrl)).status).toBe(404)
    expect((await prisma.marketFile.findUniqueOrThrow({ where: { id: fileRow.id } })).inPublic).toBe(
      false,
    )
    expect(fileRow.inPublic).toBe(true)
  })

  it('Proof 5 (Important 3): client abort mid-body returns 499 aborted immediately for errored and stalled streams', async () => {
    // 5A: Stream errors with AbortError mid-body (after first chunk is read) -> 499 aborted (never 503).
    const abortCtrl1 = new AbortController()
    let sentChunk1 = false
    const erroredStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sentChunk1) {
          sentChunk1 = true
          controller.enqueue(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))
          return
        }
        abortCtrl1.abort()
        controller.error(new DOMException('The operation was aborted', 'AbortError'))
      },
    })
    const res1 = await postPicture(
      makePictureUploadRequest(erroredStream, {
        token: ownerToken,
        contentType: 'image/jpeg',
        signal: abortCtrl1.signal,
      }),
    )
    expect(res1.status).toBe(499)
    expect((await res1.json()).code).toBe('aborted')

    // 5B: Stalled stream when request.signal aborts -> 499 aborted immediately (never waiting 30s -> 408).
    const abortCtrl2 = new AbortController()
    const firstChunkRead = makeDeferred()
    let streamCancelled = false
    let sentFirst = false
    const stalledStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sentFirst) {
          sentFirst = true
          controller.enqueue(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))
          return
        }
        // Reader has consumed the first chunk and is now blocked waiting for the next chunk.
        firstChunkRead.resolve()
      },
      cancel() {
        streamCancelled = true
      },
    })
    const req2Promise = runWithAuth(ownerToken, () =>
      postPicture(
        makePictureUploadRequest(stalledStream, {
          token: ownerToken,
          contentType: 'image/jpeg',
          signal: abortCtrl2.signal,
        }),
      ),
    )
    await firstChunkRead.promise
    abortCtrl2.abort()

    const outcome = await Promise.race([
      req2Promise.then((res) => ({ kind: 'res' as const, res })),
      new Promise<{ kind: 'hung' }>((resolve) => setTimeout(() => resolve({ kind: 'hung' }), 500)),
    ])
    expect(outcome.kind).toBe('res')
    if (outcome.kind === 'res') {
      expect(outcome.res.status).toBe(499)
      expect((await outcome.res.json()).code).toBe('aborted')
    }
    expect(streamCancelled).toBe(true)
    expect(await prisma.marketPicture.count()).toBe(0)
    expect(privateBucket.objects.size).toBe(0)
    expect(cdnBucket.objects.size).toBe(0)
  })

  it('Point 3 (A, B and hide): concurrent publish B landing after A commits and admin hides A does not leave picture on CDN', async () => {
    const pic = (
      await (
        await postPicture(
          makePictureUploadRequest(await makeJpeg(120, 90, 82), {
            token: ownerToken,
            contentType: 'image/jpeg',
          }),
        )
      ).json()
    ).picture
    const picRow = await prisma.marketPicture.findFirstOrThrow({ where: { userId: owner.id } })

    const bBeforePicPublish = makeDeferred()
    const releaseB = makeDeferred()
    let pausedB = false
    fetchHook = async (url, _req, next) => {
      if (!pausedB && url.pathname.startsWith('/internal/publish/')) {
        // B's 1st publish is B's own theme JSON (holds only B's JSON key lock, NOT pic's lock).
        // Pause right after it finishes, before B enters the picture publish loop!
        pausedB = true
        const resp = await next()
        bBeforePicPublish.resolve()
        await releaseB.promise
        return resp
      }
      return await next()
    }

    const reqBPromise = runWithAuth(ownerToken, () =>
      postItem(
        makeJsonRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: JSON.stringify({
            kind: 'theme',
            name: '并发主题B',
            content: themeWithPictures('p3-b', [pic.id]),
          }),
        }),
      ),
    )
    await bBeforePicPublish.promise

    // While B is paused right before publishing pic, A publishes with the same pic and admin hides A.
    const savedHook = fetchHook
    fetchHook = null
    const resA = await runWithAuth(ownerToken, () =>
      postItem(
        makeJsonRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: JSON.stringify({
            kind: 'theme',
            name: '并发主题A',
            content: themeWithPictures('p3-a', [pic.id]),
          }),
        }),
      ),
    )
    expect(resA.status).toBe(201)
    const itemA = (await resA.json()).item

    const hideA = await runWithAuth(adminToken, () =>
      adminModerate(
        makeJsonRequest(`http://localhost/api/admin/market/${itemA.id}`, {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({ action: 'hide', note: '隐藏A' }),
        }),
        { params: Promise.resolve({ id: itemA.id }) },
      ),
    )
    expect(hideA.status).toBe(200)
    expect(cdnBucket.objects.has(picRow.storageKey)).toBe(false)
    expect(cdnBucket.objects.has(picRow.previewKey)).toBe(false)

    // Release B so B's publishObject(pic) lands AFTER A was hidden.
    fetchHook = savedHook
    releaseB.resolve()
    const resB = await reqBPromise
    fetchHook = null

    expect(resB.status).toBe(409)
    expect((await resB.json()).code).toBe('picture_missing')
    expect(cdnBucket.objects.has(picRow.storageKey)).toBe(false)
    expect(cdnBucket.objects.has(picRow.previewKey)).toBe(false)
    expect((await fetch(pic.url)).status).toBe(404)
    expect((await fetch(pic.previewUrl)).status).toBe(404)
    expect((await prisma.marketPicture.findUniqueOrThrow({ where: { id: picRow.id } })).inPublic).toBe(
      false,
    )

    // Same-contentHash variant (created: false): B2 publishes same theme content as A2, paused before pic publish.
    const pic2 = (
      await (
        await postPicture(
          makePictureUploadRequest(await makeJpeg(120, 90, 83), {
            token: ownerToken,
            contentType: 'image/jpeg',
          }),
        )
      ).json()
    ).picture
    const picRow2 = await prisma.marketPicture.findFirstOrThrow({
      where: { userId: owner.id, itemId: null },
    })
    const sameBody = JSON.stringify({
      kind: 'theme',
      name: '并发同内容主题',
      content: themeWithPictures('p3-same', [pic2.id]),
    })
    const b2BeforePicPublish = makeDeferred()
    const releaseB2 = makeDeferred()
    let pausedB2 = false
    fetchHook = async (url, _req, next) => {
      if (!pausedB2 && url.pathname.startsWith('/internal/publish/')) {
        pausedB2 = true
        const resp = await next()
        b2BeforePicPublish.resolve()
        await releaseB2.promise
        return resp
      }
      return await next()
    }
    const reqB2Promise = runWithAuth(ownerToken, () =>
      postItem(
        makeJsonRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: sameBody,
        }),
      ),
    )
    await b2BeforePicPublish.promise

    const savedHook2 = fetchHook
    fetchHook = null
    const resA2 = await runWithAuth(ownerToken, () =>
      postItem(
        makeJsonRequest('http://localhost/api/market/items', {
          method: 'POST',
          token: ownerToken,
          body: sameBody,
        }),
      ),
    )
    expect(resA2.status).toBe(201)
    const itemA2 = (await resA2.json()).item
    expect(
      (
        await runWithAuth(adminToken, () =>
          adminModerate(
            makeJsonRequest(`http://localhost/api/admin/market/${itemA2.id}`, {
              method: 'POST',
              token: adminToken,
              body: JSON.stringify({ action: 'hide', note: '隐藏A2' }),
            }),
            { params: Promise.resolve({ id: itemA2.id }) },
          ),
        )
      ).status,
    ).toBe(200)

    fetchHook = savedHook2
    releaseB2.resolve()
    const resB2 = await reqB2Promise
    fetchHook = null
    expect(resB2.status).toBe(200)
    expect(cdnBucket.objects.has(picRow2.storageKey)).toBe(false)
    expect(cdnBucket.objects.has(picRow2.previewKey)).toBe(false)
    expect((await fetch(pic2.url)).status).toBe(404)
    expect((await prisma.marketPicture.findUniqueOrThrow({ where: { id: picRow2.id } })).inPublic).toBe(
      false,
    )
  })

  it('Important 1 (no R1b): five published items with missing files cost later writes zero extra Worker calls', async () => {
    for (let i = 0; i < 5; i++) {
      const itemId = `missing_pub_item_${i}`
      await prisma.marketItem.create({
        data: {
          id: itemId,
          userId: owner.id,
          kind: 'theme',
          name: `缺文件已发布${i}`,
          formatVersion: 3,
          content: '{}',
          contentHash: `${i + 1}`.repeat(64),
          contentBytes: 2,
          status: 'PUBLISHED',
        },
      })
      await prisma.marketFile.create({
        data: {
          id: `missing_pub_file_${i}`,
          userId: owner.id,
          itemId,
          size: 2,
          sha256: `${i + 1}`.repeat(64),
          storageKey: `market/themes/00000000-0000-0000-0000-00000000000${i}.json`,
          inPublic: false,
          createAt: new Date(Date.now() - (10 - i) * 60_000),
        },
      })
    }

    let publishCalls = 0
    fetchHook = async (url, _req, next) => {
      if (url.pathname.startsWith('/internal/publish/')) {
        publishCalls += 1
      }
      return await next()
    }
    const res = await postItem(
      makeJsonRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '正常新主题',
          content: JSON.stringify({
            version: 3,
            meta: { id: 'my.normal-after-missing' },
            light: { pc: { panel: { background: '#FFFFFF', backgroundImage: 'ink-mist' } } },
          }),
        }),
      }),
    )
    fetchHook = null
    expect(res.status).toBe(201)
    expect(publishCalls).toBe(1)
  })

  it('Point 8: a picture whose object is missing is detached on publish 409 so re-upload returns 201 and second publish succeeds', async () => {
    const picBytes = await makeJpeg(160, 120, 88)
    const up1Res = await postPicture(
      makePictureUploadRequest(picBytes, { token: ownerToken, contentType: 'image/jpeg' }),
    )
    expect(up1Res.status).toBe(201)
    const up1 = (await up1Res.json()).picture
    const row1 = await prisma.marketPicture.findFirstOrThrow({ where: { userId: owner.id } })

    // Remove the full object from private bucket (leaving previewKey behind).
    privateBucket.objects.delete(row1.storageKey)

    const pub1Res = await postItem(
      makeJsonRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '缺对象重传主题',
          content: themeWithPictures('p8', [up1.id]),
        }),
      }),
    )
    expect(pub1Res.status).toBe(409)
    expect((await pub1Res.json()).code).toBe('picture_missing')
    // Nobody can link the broken row any more; the next clean-up removes it with the leftover object.
    expect((await prisma.marketPicture.findUniqueOrThrow({ where: { id: row1.id } })).userId).toBeNull()
    await collectMarketFileGarbage()
    expect(await prisma.marketPicture.findUnique({ where: { id: row1.id } })).toBeNull()
    expect(privateBucket.objects.has(row1.previewKey)).toBe(false)

    // Re-upload the same bytes -> must create a fresh row (201, NOT 200).
    const up2Res = await postPicture(
      makePictureUploadRequest(picBytes, { token: ownerToken, contentType: 'image/jpeg' }),
    )
    expect(up2Res.status).toBe(201)
    const up2 = (await up2Res.json()).picture
    expect(up2.id).toBe(up1.id)
    expect(up2.url).not.toBe(up1.url)

    // Second publish succeeds and both picture files load from CDN.
    const pub2Res = await postItem(
      makeJsonRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({
          kind: 'theme',
          name: '缺对象重传主题',
          content: themeWithPictures('p8', [up2.id]),
        }),
      }),
    )
    expect(pub2Res.status).toBe(201)
    expect((await fetch(up2.url)).status).toBe(200)
    expect((await fetch(up2.previewUrl)).status).toBe(200)
  })

  async function publishPicturedTheme(tag: string, seed: number) {
    const pic = (
      await (
        await postPicture(
          makePictureUploadRequest(await makeJpeg(120, 90, seed), {
            token: ownerToken,
            contentType: 'image/jpeg',
          }),
        )
      ).json()
    ).picture
    const res = await postItem(
      makeJsonRequest('http://localhost/api/market/items', {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify({ kind: 'theme', name: tag, content: themeWithPictures(tag, [pic.id]) }),
      }),
    )
    expect(res.status).toBe(201)
    const item = (await res.json()).item
    const row = await prisma.marketPicture.findFirstOrThrow({ where: { itemId: item.id } })
    return { item, row }
  }

  function moderate(itemId: string, action: 'hide' | 'show') {
    return adminModerate(
      makeJsonRequest(`http://localhost/api/admin/market/${itemId}`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify(action === 'hide' ? { action, note: '测试' } : { action }),
      }),
      { params: Promise.resolve({ id: itemId }) },
    )
  }

  it('a stale sync(HIDDEN) never takes a picture off the CDN after an admin show, even when storage fails next', async () => {
    const { item, row } = await publishPicturedTheme('stale-hidden', 91)
    expect((await moderate(item.id, 'hide')).status).toBe(200)

    const targetRead = makeDeferred()
    const release = makeDeferred()
    const origTx = prisma.$transaction.bind(prisma)
    const txSpy = vi.spyOn(prisma, '$transaction').mockImplementation((async (...args: Parameters<typeof prisma.$transaction>) => {
      txSpy.mockRestore()
      const res = await origTx(...args)
      targetRead.resolve()
      await release.promise
      return res
    }) as typeof prisma.$transaction)
    const stale = syncMarketItemFileLocation(item.id)
    await targetRead.promise

    expect((await moderate(item.id, 'show')).status).toBe(200)
    storageFault = (url) =>
      url.pathname.startsWith('/internal/publish/') ? new Response('down', { status: 503 }) : null
    release.resolve()
    await stale.catch(() => {})
    storageFault = null

    for (const key of [row.storageKey, row.previewKey]) {
      expect(cdnBucket.objects.has(key)).toBe(true)
    }
  })

  it('a picture put back on the CDN right after a hide stays marked, so the clean-up removes it', async () => {
    const { item, row } = await publishPicturedTheme('late-clear', 92)
    await prisma.marketItem.update({ where: { id: item.id }, data: { status: 'HIDDEN' } })

    // Hold the sync after it took everything off the CDN, before its closing transaction.
    const unpublished = makeDeferred()
    const release = makeDeferred()
    const origTx = prisma.$transaction.bind(prisma)
    let calls = 0
    const txSpy = vi.spyOn(prisma, '$transaction').mockImplementation((async (...args: Parameters<typeof prisma.$transaction>) => {
      if (++calls === 2) {
        txSpy.mockRestore()
        unpublished.resolve()
        await release.promise
      }
      return await origTx(...args)
    }) as typeof prisma.$transaction)
    const hideSync = syncMarketItemFileLocation(item.id)
    await unpublished.promise
    expect(cdnBucket.objects.has(row.storageKey)).toBe(false)

    // A show publishes the full picture, fails at the preview and cannot take anything back.
    let publishes = 0
    storageFault = (url) =>
      url.pathname.startsWith('/internal/unpublish/') ||
      // 1 = theme file, 2 = full picture, 3 = preview
      (url.pathname.startsWith('/internal/publish/') && ++publishes >= 3)
        ? new Response('down', { status: 503 })
        : null
    expect((await moderate(item.id, 'show')).status).toBe(503)
    storageFault = null
    expect(cdnBucket.objects.has(row.storageKey)).toBe(true)

    release.resolve()
    await hideSync
    await collectMarketFileGarbage()
    expect(cdnBucket.objects.size).toBe(0)
  })
})
