import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker, { type Env, type R2BucketBinding } from './index'
import {
  MARKET_KEYBOARD_MAX_FILE_BYTES,
  MARKET_SCHEME_MAX_FILE_BYTES,
  MARKET_THEME_MAX_FILE_BYTES,
  signToken,
  verifyToken,
  type FileToken,
} from './token'

const secret = 'unit-test-files-secret'
const uuid = '12345678-1234-1234-1234-123456789abc'
const themeKey = `market/themes/${uuid}.json`
const keyboardKey = `market/keyboards/${uuid}.json`
const schemeKey = `market/schemes/${uuid}.zip`
const pictureJpgKey = `market/pictures/${uuid}.jpg`
const picturePngKey = `market/pictures/${uuid}.png`
const picturePreviewJpgKey = `market/pictures/${uuid}-480.jpg`
const picturePreviewPngKey = `market/pictures/${uuid}-480.png`
const legacyKey = `scheme-packages/7/${uuid}.zip`
const sha256 = 'a'.repeat(64)
const checksum = new Uint8Array(32).fill(0xaa).buffer
const exp = 1_794_355_800
const now = 1_794_355_200

function createMockBucket(): R2BucketBinding & {
  head: ReturnType<typeof vi.fn>
  get: ReturnType<typeof vi.fn>
  put: ReturnType<typeof vi.fn>
  delete: ReturnType<typeof vi.fn>
} {
  return {
    head: vi.fn(),
    get: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  }
}

let bucket: ReturnType<typeof createMockBucket>
let cdn: ReturnType<typeof createMockBucket>
let env: Env

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-11T00:00:00Z'))
  bucket = createMockBucket()
  cdn = createMockBucket()
  bucket.head.mockResolvedValue(null)
  cdn.head.mockResolvedValue(null)
  bucket.put.mockResolvedValue({ size: 2, checksums: { sha256: checksum } })
  cdn.put.mockResolvedValue({ size: 2, checksums: { sha256: checksum } })
  env = { FILES_SIGNING_SECRET: secret, BUCKET: bucket, CDN: cdn }
})

afterEach(() => vi.useRealTimers())

describe('scheme files Worker market support', () => {
  it('validates market key patterns and per-kind put size limits in tokens', async () => {
    for (const [key, maxSize] of [
      [themeKey, MARKET_THEME_MAX_FILE_BYTES],
      [keyboardKey, MARKET_KEYBOARD_MAX_FILE_BYTES],
      [schemeKey, MARKET_SCHEME_MAX_FILE_BYTES],
    ] as const) {
      const okPayload: FileToken = { op: 'put', key, size: maxSize, sha256, exp }
      const token = await signToken(okPayload, secret)
      expect(await verifyToken(token, secret, 'put', now)).toEqual(okPayload)

      await expect(
        signToken({ op: 'put', key, size: maxSize + 1, sha256, exp }, secret),
      ).rejects.toThrow('Invalid file token claims')
    }

    // Disallowed keys and mismatched extensions are rejected.
    for (const badKey of [
      `market/themes/${uuid}.zip`,
      `market/keyboards/${uuid}.zip`,
      `market/schemes/${uuid}.json`,
      `market/other/${uuid}.json`,
      `market/themes/not-a-uuid.json`,
      `releases/app/v1/app.dmg`,
    ]) {
      await expect(
        signToken({ op: 'publish', key: badKey, exp }, secret),
      ).rejects.toThrow('Invalid file token claims')
    }

    // publish and unpublish are strictly rejected for legacy scheme-packages keys.
    await expect(signToken({ op: 'publish', key: legacyKey, exp }, secret)).rejects.toThrow(
      'Invalid file token claims',
    )
    await expect(signToken({ op: 'unpublish', key: legacyKey, exp }, secret)).rejects.toThrow(
      'Invalid file token claims',
    )
  })

  it('uploads market JSON to BUCKET with application/json content type and market ZIP with application/zip', async () => {
    const jsonToken = await signToken({ op: 'put', key: themeKey, size: 2, sha256, exp }, secret)
    const jsonReq = new Request(`https://files.keytao.rea.ink/u/${jsonToken}`, {
      method: 'PUT',
      body: '{}',
      headers: { 'Content-Length': '2' },
    })
    const jsonRes = await worker.fetch(jsonReq, env)
    expect(jsonRes.status).toBe(201)
    expect(bucket.put).toHaveBeenCalledWith(themeKey, jsonReq.body, {
      sha256,
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
      onlyIf: { etagDoesNotMatch: '*' },
    })
    expect(cdn.put).not.toHaveBeenCalled()

    const zipToken = await signToken({ op: 'put', key: schemeKey, size: 3, sha256, exp }, secret)
    const zipReq = new Request(`https://files.keytao.rea.ink/u/${zipToken}`, {
      method: 'PUT',
      body: 'zip',
      headers: { 'Content-Length': '3' },
    })
    const zipRes = await worker.fetch(zipReq, env)
    expect(zipRes.status).toBe(201)
    expect(bucket.put).toHaveBeenCalledWith(schemeKey, zipReq.body, {
      sha256,
      httpMetadata: { contentType: 'application/zip' },
      onlyIf: { etagDoesNotMatch: '*' },
    })
  })

  it('publish copies body from BUCKET to CDN with sha256 and keeps the master copy in BUCKET', async () => {
    const stream = new Response('zip-payload').body!
    bucket.get.mockResolvedValue({ size: 11, checksums: { sha256: checksum }, body: stream })
    cdn.put.mockResolvedValue({ size: 11, checksums: { sha256: checksum } })

    const token = await signToken({ op: 'publish', key: schemeKey, exp }, secret)
    const res = await worker.fetch(
      new Request(`https://files.keytao.rea.ink/internal/publish/${token}`, { method: 'POST' }),
      env,
    )
    expect(res.status).toBe(204)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    // Verifies streaming: exact ReadableStream instance forwarded to CDN.put.
    expect(cdn.put).toHaveBeenCalledWith(schemeKey, stream, {
      sha256,
      httpMetadata: { contentType: 'application/zip' },
      onlyIf: { etagDoesNotMatch: '*' },
    })
    expect(bucket.delete).not.toHaveBeenCalled()
  })

  it('publish does not delete from BUCKET when CDN write fails', async () => {
    bucket.get.mockResolvedValue({
      size: 2,
      checksums: { sha256: checksum },
      body: new Response('{}').body!,
    })
    cdn.put.mockRejectedValue(new Error('R2 checksum mismatch'))

    const token = await signToken({ op: 'publish', key: themeKey, exp }, secret)
    const res = await worker.fetch(
      new Request(`https://files.keytao.rea.ink/internal/publish/${token}`, { method: 'POST' }),
      env,
    )
    expect(res.status).toBe(502)
    expect(bucket.delete).not.toHaveBeenCalled()
  })

  it('publish is idempotent when already in CDN (keeps BUCKET master) and returns 404 when absent from both', async () => {
    const token = await signToken({ op: 'publish', key: keyboardKey, exp }, secret)
    const req = () =>
      new Request(`https://files.keytao.rea.ink/internal/publish/${token}`, { method: 'POST' })

    // Absent from both -> 404
    bucket.get.mockResolvedValue(null)
    cdn.head.mockResolvedValue(null)
    expect((await worker.fetch(req(), env)).status).toBe(404)

    // Already in CDN -> returns 204 without copying or deleting from BUCKET
    cdn.head.mockResolvedValue({ size: 2, checksums: { sha256: checksum } })
    const res = await worker.fetch(req(), env)
    expect(res.status).toBe(204)
    expect(cdn.put).not.toHaveBeenCalled()
    expect(bucket.delete).not.toHaveBeenCalled()
  })

  it('unpublish deletes only from CDN when BUCKET keeps master, recovers from CDN if missing in BUCKET, and returns 404 when absent from both', async () => {
    const token = await signToken({ op: 'unpublish', key: schemeKey, exp }, secret)
    const req = () =>
      new Request(`https://files.keytao.rea.ink/internal/unpublish/${token}`, { method: 'POST' })

    // Normal path: master is already in BUCKET -> instant O(1) delete from CDN, no copy.
    bucket.head.mockResolvedValue({ size: 3, checksums: { sha256: checksum } })
    expect((await worker.fetch(req(), env)).status).toBe(204)
    expect(cdn.get).not.toHaveBeenCalled()
    expect(bucket.put).not.toHaveBeenCalled()
    expect(cdn.delete).toHaveBeenCalledWith(schemeKey)

    // Recovery path: missing in BUCKET -> copies CDN -> BUCKET first, then deletes CDN.
    vi.clearAllMocks()
    bucket.head.mockResolvedValue(null)
    const stream = new Response('zip').body!
    const callOrder: string[] = []
    cdn.get.mockResolvedValue({ size: 3, checksums: { sha256: checksum }, body: stream })
    bucket.put.mockImplementation(async () => {
      callOrder.push('bucket.put')
      return { size: 3, checksums: { sha256: checksum } }
    })
    cdn.delete.mockImplementation(async () => {
      callOrder.push('cdn.delete')
    })

    const recoverRes = await worker.fetch(req(), env)
    expect(recoverRes.status).toBe(204)
    expect(bucket.put).toHaveBeenCalledWith(schemeKey, stream, {
      sha256,
      httpMetadata: { contentType: 'application/zip' },
      onlyIf: { etagDoesNotMatch: '*' },
    })
    expect(callOrder).toEqual(['bucket.put', 'cdn.delete'])

    // Absent from both -> 404
    bucket.head.mockResolvedValue(null)
    cdn.get.mockResolvedValue(null)
    expect((await worker.fetch(req(), env)).status).toBe(404)
  })

  it('delete removes market keys from both buckets, while legacy keys only touch BUCKET', async () => {
    const marketToken = await signToken({ op: 'delete', key: schemeKey, exp }, secret)
    const res1 = await worker.fetch(
      new Request(`https://files.keytao.rea.ink/internal/delete/${marketToken}`, { method: 'POST' }),
      env,
    )
    expect(res1.status).toBe(204)
    expect(bucket.delete).toHaveBeenCalledWith(schemeKey)
    expect(cdn.delete).toHaveBeenCalledWith(schemeKey)

    vi.clearAllMocks()
    const legacyToken = await signToken({ op: 'delete', key: legacyKey, exp }, secret)
    const res2 = await worker.fetch(
      new Request(`https://files.keytao.rea.ink/internal/delete/${legacyToken}`, { method: 'POST' }),
      env,
    )
    expect(res2.status).toBe(204)
    expect(bucket.delete).toHaveBeenCalledWith(legacyKey)
    expect(cdn.delete).not.toHaveBeenCalled()
  })

  it('fails closed with 503 when CDN binding is missing on market CDN operations', async () => {
    const envWithoutCdn: Env = { FILES_SIGNING_SECRET: secret, BUCKET: bucket }
    const pubToken = await signToken({ op: 'publish', key: themeKey, exp }, secret)
    const unpubToken = await signToken({ op: 'unpublish', key: themeKey, exp }, secret)
    const delToken = await signToken({ op: 'delete', key: themeKey, exp }, secret)

    expect(
      (
        await worker.fetch(
          new Request(`https://files.keytao.rea.ink/internal/publish/${pubToken}`, { method: 'POST' }),
          envWithoutCdn,
        )
      ).status,
    ).toBe(503)
    expect(
      (
        await worker.fetch(
          new Request(`https://files.keytao.rea.ink/internal/unpublish/${unpubToken}`, {
            method: 'POST',
          }),
          envWithoutCdn,
        )
      ).status,
    ).toBe(503)
    expect(
      (
        await worker.fetch(
          new Request(`https://files.keytao.rea.ink/internal/delete/${delToken}`, { method: 'POST' }),
          envWithoutCdn,
        )
      ).status,
    ).toBe(503)

    const putToken = await signToken({ op: 'put', key: themeKey, size: 2, sha256, exp }, secret)
    expect(
      (
        await worker.fetch(
          new Request(`https://files.keytao.rea.ink/u/${putToken}`, {
            method: 'PUT',
            body: '{}',
            headers: { 'Content-Length': '2' },
          }),
          envWithoutCdn,
        )
      ).status,
    ).toBe(503)

    const headToken = await signToken({ op: 'head', key: themeKey, exp }, secret)
    expect(
      (
        await worker.fetch(
          new Request(`https://files.keytao.rea.ink/internal/head/${headToken}`, { method: 'POST' }),
          envWithoutCdn,
        )
      ).status,
    ).toBe(503)
  })

  it('M3/S2: market head falls back to CDN and market put rejects replay already in CDN', async () => {
    // Object already published to CDN (absent from BUCKET).
    bucket.head.mockResolvedValue(null)
    cdn.head.mockResolvedValue({ size: 11, checksums: { sha256: checksum } })

    // M3: head falls back to CDN and returns verified size + sha256.
    const headToken = await signToken({ op: 'head', key: schemeKey, exp }, secret)
    const headRes = await worker.fetch(
      new Request(`https://files.keytao.rea.ink/internal/head/${headToken}`, { method: 'POST' }),
      env,
    )
    expect(headRes.status).toBe(200)
    expect(await headRes.json()).toEqual({ size: 11, sha256 })

    // S2: replaying PUT after publish returns 409 and does not write to BUCKET.
    const putToken = await signToken({ op: 'put', key: schemeKey, size: 11, sha256, exp }, secret)
    const putRes = await worker.fetch(
      new Request(`https://files.keytao.rea.ink/u/${putToken}`, {
        method: 'PUT',
        body: 'zip-payload',
        headers: { 'Content-Length': '11' },
      }),
      env,
    )
    expect(putRes.status).toBe(409)
    expect(bucket.put).not.toHaveBeenCalled()
  })

  it('validates market picture key patterns, size limits, content-type and inline disposition', async () => {
    const maxPictureBytes = 1024 * 1024
    const maxPreviewBytes = 256 * 1024

    for (const [key, maxSize] of [
      [pictureJpgKey, maxPictureBytes],
      [picturePngKey, maxPictureBytes],
      [picturePreviewJpgKey, maxPreviewBytes],
      [picturePreviewPngKey, maxPreviewBytes],
    ] as const) {
      const okPayload: FileToken = { op: 'put', key, size: maxSize, sha256, exp }
      const token = await signToken(okPayload, secret)
      expect(await verifyToken(token, secret, 'put', now)).toEqual(okPayload)

      await expect(
        signToken({ op: 'put', key, size: maxSize + 1, sha256, exp }, secret),
      ).rejects.toThrow('Invalid file token claims')
    }

    for (const badKey of [
      `market/pictures/${uuid}-320.jpg`,
      `market/pictures/${uuid}-320.png`,
      `market/pictures/${uuid}.webp`,
      `market/pictures/not-a-uuid.png`,
    ]) {
      await expect(
        signToken({ op: 'publish', key: badKey, exp }, secret),
      ).rejects.toThrow('Invalid file token claims')
    }

    // PUT stores image/jpeg and image/png in BUCKET, and GET returns inline + nosniff.
    for (const [key, expectedType] of [
      [pictureJpgKey, 'image/jpeg'],
      [picturePngKey, 'image/png'],
      [picturePreviewJpgKey, 'image/jpeg'],
      [picturePreviewPngKey, 'image/png'],
    ] as const) {
      const putToken = await signToken({ op: 'put', key, size: 4, sha256, exp }, secret)
      const putReq = new Request(`https://files.keytao.rea.ink/u/${putToken}`, {
        method: 'PUT',
        body: 'img!',
        headers: { 'Content-Length': '4' },
      })
      const putRes = await worker.fetch(putReq, env)
      expect(putRes.status).toBe(201)
      expect(bucket.put).toHaveBeenCalledWith(key, putReq.body, {
        sha256,
        httpMetadata: { contentType: expectedType },
        onlyIf: { etagDoesNotMatch: '*' },
      })

      bucket.get.mockResolvedValueOnce({
        size: 4,
        checksums: { sha256: checksum },
        body: new Response('img!').body!,
      })
      const getToken = await signToken({ op: 'get', key, filename: 'pic.jpg', exp }, secret)
      const getRes = await worker.fetch(
        new Request(`https://files.keytao.rea.ink/d/${getToken}`),
        env,
      )
      expect(getRes.status).toBe(200)
      expect(getRes.headers.get('Content-Type')).toBe(expectedType)
      expect(getRes.headers.get('Content-Disposition')).toBe('inline')
      expect(getRes.headers.get('X-Content-Type-Options')).toBe('nosniff')
    }
  })
})
