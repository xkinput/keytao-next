import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  handleCdnRequest,
  inferContentType,
  isAppInstallerKey,
  normalizeObjectKey,
  type Env,
} from './index'

const mediaKey = 'media/4.0.0/keytao-4.0.mp4'
const prereleaseMediaKey = 'media/4.0.0-alpha.1/keytao-4.0-preview.mp4'
const sha256Hex = 'ef'.repeat(32)
const sha256Buf = new Uint8Array(32).fill(0xef).buffer

const bucket = {
  head: vi.fn(),
  get: vi.fn(),
}
const env: Env = { BUCKET: bucket }

function makeCtx() {
  const tasks: Promise<unknown>[] = []
  return {
    ctx: {
      waitUntil(promise: Promise<unknown>) {
        tasks.push(promise)
      },
    },
    flush: () => Promise.all(tasks),
  }
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe('public CDN Worker media files', () => {
  it('accepts strict media/<version>/<name>.mp4 keys and rejects invalid paths', () => {
    expect(normalizeObjectKey(`/${mediaKey}`)).toBe(mediaKey)
    expect(normalizeObjectKey(`/${prereleaseMediaKey}`)).toBe(prereleaseMediaKey)
    expect(normalizeObjectKey('/media/10.2.3-rc.2/clip-1.2.mp4')).toBe(
      'media/10.2.3-rc.2/clip-1.2.mp4'
    )

    // Reject v-prefixed version, non-semver, bad filenames, uppercase, extra segments, or non-mp4
    expect(normalizeObjectKey('/media/v4.0.0/keytao-4.0.mp4')).toBeNull()
    expect(normalizeObjectKey('/media/4.0/keytao-4.0.mp4')).toBeNull()
    expect(normalizeObjectKey('/media/4.0.0/KeyTao-4.0.mp4')).toBeNull()
    expect(normalizeObjectKey('/media/4.0.0/keytao_4.0.mp4')).toBeNull()
    expect(normalizeObjectKey('/media/4.0.0/.mp4')).toBeNull()
    expect(normalizeObjectKey('/media/4.0.0/keytao-4.0.webm')).toBeNull()
    expect(normalizeObjectKey('/media/4.0.0/keytao-4.0.MP4')).toBeNull()
    expect(normalizeObjectKey('/media/4.0.0/sub/keytao-4.0.mp4')).toBeNull()
    expect(normalizeObjectKey('/media/4.0.0/../keytao-4.0.mp4')).toBeNull()
    expect(normalizeObjectKey('/media/keytao-4.0.mp4')).toBeNull()
  })

  it('infers video/mp4 for .mp4 keys and does not classify them as app installers', () => {
    expect(inferContentType(mediaKey)).toBe('video/mp4')
    expect(isAppInstallerKey(mediaKey)).toBe(false)
  })

  it('serves media mp4 inline as video/mp4 with immutable cache and nosniff', async () => {
    const body = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70])
    bucket.get.mockResolvedValue({
      size: body.byteLength,
      httpEtag: '"film-4.0"',
      checksums: { sha256: sha256Buf },
      httpMetadata: {
        contentType: 'application/octet-stream',
        cacheControl: 'public, max-age=60',
        contentDisposition: 'attachment; filename="wrong.bin"',
      },
      body: new Response(body).body,
    })

    const res = await handleCdnRequest(
      new Request(`https://dl.keytao.rea.ink/${mediaKey}`),
      env,
      undefined,
      null
    )

    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('video/mp4')
    expect(res.headers.get('Content-Disposition')).toBe('inline')
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=31536000, s-maxage=31536000, immutable')
    expect(res.headers.get('Accept-Ranges')).toBe('bytes')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('X-Checksum-Sha256')).toBe(sha256Hex)
    expect(res.headers.get('Content-Length')).toBe(String(body.byteLength))
  })

  it('supports 206 byte ranges for video seeking and 416 for out-of-range requests', async () => {
    bucket.head.mockResolvedValue({
      size: 10000,
      httpEtag: '"film-4.0"',
    })
    bucket.get.mockResolvedValue({
      size: 10000,
      httpEtag: '"film-4.0"',
      body: new Response(new Uint8Array(1024)).body,
    })

    const partial = await handleCdnRequest(
      new Request(`https://dl.keytao.rea.ink/${mediaKey}`, {
        headers: { Range: 'bytes=1024-2047' },
      }),
      env,
      undefined,
      null
    )

    expect(partial.status).toBe(206)
    expect(partial.headers.get('Content-Type')).toBe('video/mp4')
    expect(partial.headers.get('Content-Disposition')).toBe('inline')
    expect(partial.headers.get('Cache-Control')).toBe(
      'public, max-age=31536000, s-maxage=31536000, immutable'
    )
    expect(partial.headers.get('Accept-Ranges')).toBe('bytes')
    expect(partial.headers.get('Content-Range')).toBe('bytes 1024-2047/10000')
    expect(partial.headers.get('Content-Length')).toBe('1024')
    expect(bucket.get).toHaveBeenCalledWith(mediaKey, { range: { offset: 1024, length: 1024 } })

    const outOfRange = await handleCdnRequest(
      new Request(`https://dl.keytao.rea.ink/${mediaKey}`, {
        headers: { Range: 'bytes=20000-20499' },
      }),
      env,
      undefined,
      null
    )
    expect(outOfRange.status).toBe(416)
    expect(outOfRange.headers.get('Content-Range')).toBe('bytes */10000')
  })

  it('never reports media requests to app download stats on 200 or 206 from byte 0', async () => {
    const configuredEnv: Env = {
      BUCKET: bucket,
      STATS_INGEST_URL: 'https://keytao.rea.ink/api/stats/download',
      STATS_INGEST_SECRET: 'cdn-secret-value',
    }
    bucket.head.mockResolvedValue({ size: 5000, httpEtag: '"film-4.0"' })
    bucket.get.mockImplementation(async () => ({
      size: 5000,
      httpEtag: '"film-4.0"',
      body: new Response('video-chunk').body,
    }))
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    const { ctx, flush } = makeCtx()

    const fullRes = await handleCdnRequest(
      new Request(`https://dl.keytao.rea.ink/${mediaKey}`),
      configuredEnv,
      ctx,
      null,
      fetchMock
    )
    expect(fullRes.status).toBe(200)

    const partialRes = await handleCdnRequest(
      new Request(`https://dl.keytao.rea.ink/${mediaKey}`, {
        headers: { Range: 'bytes=0-1023' },
      }),
      configuredEnv,
      ctx,
      null,
      fetchMock
    )
    expect(partialRes.status).toBe(206)

    await flush()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
