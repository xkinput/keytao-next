import { beforeEach, describe, expect, it, vi } from 'vitest'
import worker, {
  handleCdnRequest,
  inferContentType,
  normalizeObjectKey,
  parseRangeHeader,
  type EdgeCache,
  type Env,
} from './index'

const sha256Hex = 'ab'.repeat(32)
const sha256Buf = new Uint8Array(32).fill(0xab).buffer

const bucket = {
  head: vi.fn(),
  get: vi.fn(),
}
const env: Env = { BUCKET: bucket }

beforeEach(() => {
  vi.resetAllMocks()
})

describe('public CDN Worker (dl.keytao.rea.ink)', () => {
  it('validates allowed public object prefixes and rejects traversal or private paths', () => {
    expect(normalizeObjectKey('/releases/app/index.json')).toBe('releases/app/index.json')
    expect(normalizeObjectKey('/releases/app/v2.4.0/keytao-app-2.4.0-macos-arm64.dmg')).toBe(
      'releases/app/v2.4.0/keytao-app-2.4.0-macos-arm64.dmg'
    )
    expect(normalizeObjectKey('/schemes/manifest.json')).toBe('schemes/manifest.json')
    expect(normalizeObjectKey('/schemes/packages/schemes/keytao/v1.4.0/keytao-v1.4.0.zip')).toBe(
      'schemes/packages/schemes/keytao/v1.4.0/keytao-v1.4.0.zip'
    )

    expect(normalizeObjectKey('/')).toBeNull()
    expect(normalizeObjectKey('/releases/app/../secret')).toBeNull()
    expect(normalizeObjectKey('/releases/app//index.json')).toBeNull()
    expect(normalizeObjectKey('/scheme-packages/7/private.zip')).toBeNull()
    expect(normalizeObjectKey('/%E0%A4%A')).toBeNull()
  })

  it('infers accurate MIME types for manifests, installers, archives, and models', () => {
    expect(inferContentType('releases/app/index.json')).toBe('application/json; charset=utf-8')
    expect(inferContentType('releases/app/v2.4.0/keytao-app-2.4.0-macos-arm64.dmg')).toBe(
      'application/x-apple-diskimage'
    )
    expect(inferContentType('releases/app/v2.4.0/keytao-app-2.4.0-windows-x64-setup.exe')).toBe(
      'application/vnd.microsoft.portable-executable'
    )
    expect(inferContentType('releases/app/v2.4.0/keytao-app-2.4.0-linux-x64.deb')).toBe(
      'application/vnd.debian.binary-package'
    )
    expect(inferContentType('releases/app/v2.4.0/keytao-app-2.4.0-linux-x64.rpm')).toBe(
      'application/x-rpm'
    )
    expect(inferContentType('releases/app/v2.4.0/keytao-app-2.4.0-android-arm64-release.apk')).toBe(
      'application/vnd.android.package-archive'
    )
    expect(inferContentType('schemes/packages/models/wanxiang/LTS/wanxiang-lts-zh-hans.gram')).toBe(
      'application/octet-stream'
    )
  })

  it('serves mutable manifests with short TTL cache-control and no attachment header', async () => {
    const payload = JSON.stringify({ schemaVersion: 1, releases: [] })
    bucket.get.mockResolvedValue({
      size: payload.length,
      httpEtag: '"manifest-v1"',
      body: new Response(payload).body,
    })

    const res = await handleCdnRequest(
      new Request('https://dl.keytao.rea.ink/releases/app/index.json'),
      env,
      undefined,
      null
    )

    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
    expect(res.headers.get('Cache-Control')).toContain('max-age=300')
    expect(res.headers.get('Content-Disposition')).toBeNull()
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(await res.json()).toEqual({ schemaVersion: 1, releases: [] })
  })

  it('serves immutable versioned release binaries with SHA-256 header, Content-Length, and attachment filename', async () => {
    const body = 'installer-binary'
    bucket.get.mockResolvedValue({
      size: body.length,
      httpEtag: '"etag-dmg"',
      checksums: { sha256: sha256Buf },
      body: new Response(body).body,
    })

    const res = await handleCdnRequest(
      new Request('https://dl.keytao.rea.ink/releases/app/v2.4.0/keytao-app-2.4.0-macos-arm64.dmg'),
      env,
      undefined,
      null
    )

    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toContain('immutable')
    expect(res.headers.get('Content-Length')).toBe(String(body.length))
    expect(res.headers.get('X-Checksum-Sha256')).toBe(sha256Hex)
    expect(res.headers.get('Content-Disposition')).toContain(
      'filename="keytao-app-2.4.0-macos-arm64.dmg"'
    )
    expect(await res.text()).toBe(body)
  })

  it('supports HEAD metadata requests and ETag 304 Not Modified without reading body', async () => {
    bucket.head.mockResolvedValue({
      size: 1024,
      httpEtag: '"commit-etag"',
      customMetadata: { sha256: sha256Hex },
    })

    const headRes = await handleCdnRequest(
      new Request(
        'https://dl.keytao.rea.ink/schemes/packages/git/rime__rime-wubi/abc123456789/rime-wubi.zip',
        { method: 'HEAD' }
      ),
      env,
      undefined,
      null
    )
    expect(headRes.status).toBe(200)
    expect(headRes.headers.get('ETag')).toBe('"commit-etag"')
    expect(headRes.headers.get('Content-Length')).toBe('1024')
    expect(headRes.headers.get('X-Checksum-Sha256')).toBe(sha256Hex)
    expect(bucket.get).not.toHaveBeenCalled()

    const notModified = await handleCdnRequest(
      new Request(
        'https://dl.keytao.rea.ink/schemes/packages/git/rime__rime-wubi/abc123456789/rime-wubi.zip',
        { method: 'HEAD', headers: { 'If-None-Match': '"commit-etag"' } }
      ),
      env,
      undefined,
      null
    )
    expect(notModified.status).toBe(304)
  })

  it('supports HTTP byte-range downloads (206 Partial Content) and rejects invalid ranges (416)', async () => {
    expect(parseRangeHeader('bytes=0-9')).toEqual({ kind: 'offset', offset: 0, length: 10 })
    expect(parseRangeHeader('bytes=10-')).toEqual({ kind: 'offset', offset: 10 })
    expect(parseRangeHeader('bytes=-5')).toEqual({ kind: 'suffix', suffix: 5 })
    expect(parseRangeHeader('bytes=20-10')).toEqual({ kind: 'invalid' })

    bucket.head.mockResolvedValue({ size: 100, httpEtag: '"gram"' })
    bucket.get.mockResolvedValue({
      size: 100,
      httpEtag: '"gram"',
      body: new Response('0123456789').body,
    })

    const partial = await handleCdnRequest(
      new Request(
        'https://dl.keytao.rea.ink/schemes/packages/models/wanxiang/LTS/wanxiang-lts-zh-hans.gram',
        { headers: { Range: 'bytes=10-19' } }
      ),
      env,
      undefined,
      null
    )
    expect(partial.status).toBe(206)
    expect(partial.headers.get('Content-Range')).toBe('bytes 10-19/100')
    expect(partial.headers.get('Content-Length')).toBe('10')
    expect(bucket.get).toHaveBeenCalledWith(
      'schemes/packages/models/wanxiang/LTS/wanxiang-lts-zh-hans.gram',
      { range: { offset: 10, length: 10 } }
    )

    const outOfBounds = await handleCdnRequest(
      new Request(
        'https://dl.keytao.rea.ink/schemes/packages/models/wanxiang/LTS/wanxiang-lts-zh-hans.gram',
        { headers: { Range: 'bytes=200-250' } }
      ),
      env,
      undefined,
      null
    )
    expect(outOfBounds.status).toBe(416)
    expect(outOfBounds.headers.get('Content-Range')).toBe('bytes */100')
  })

  it('populates and serves from Edge Cache on repeated GET/HEAD requests', async () => {
    const store = new Map<string, Response>()
    const edgeCache: EdgeCache = {
      async match(req) {
        return store.get(req.url)?.clone()
      },
      async put(req, res) {
        store.set(req.url, res.clone())
      },
    }
    bucket.get.mockResolvedValueOnce({
      size: 4,
      httpEtag: '"v1"',
      body: new Response('data').body,
    })

    const first = await handleCdnRequest(
      new Request('https://dl.keytao.rea.ink/schemes/packages/schemes/keytao/v1.4.0/keytao-v1.4.0.zip'),
      env,
      undefined,
      edgeCache
    )
    expect(first.status).toBe(200)
    expect(await first.text()).toBe('data')
    expect(bucket.get).toHaveBeenCalledTimes(1)

    const second = await handleCdnRequest(
      new Request('https://dl.keytao.rea.ink/schemes/packages/schemes/keytao/v1.4.0/keytao-v1.4.0.zip'),
      env,
      undefined,
      edgeCache
    )
    expect(second.status).toBe(200)
    expect(await second.text()).toBe('data')
    expect(bucket.get).toHaveBeenCalledTimes(1)
  })

  it('handles OPTIONS CORS preflight, healthz, and rejects write methods with 405', async () => {
    const options = await worker.fetch(
      new Request('https://dl.keytao.rea.ink/releases/app/index.json', { method: 'OPTIONS' }),
      env
    )
    expect(options.status).toBe(204)
    expect(options.headers.get('Access-Control-Allow-Methods')).toBe('GET, HEAD, OPTIONS')

    const health = await worker.fetch(new Request('https://dl.keytao.rea.ink/healthz'), env)
    expect(health.status).toBe(200)
    expect(await health.text()).toBe('ok')

    const put = await worker.fetch(
      new Request('https://dl.keytao.rea.ink/releases/app/index.json', {
        method: 'PUT',
        body: '{}',
      }),
      env
    )
    expect(put.status).toBe(405)
    expect(bucket.get).not.toHaveBeenCalled()
  })
})

describe('public CDN Worker app download stats reporting', () => {
  const installerUrl = 'https://dl.keytao.rea.ink/releases/app/v4.0.0/keytao-app-4.0.0-macos-arm64.dmg'
  const installerKey = 'releases/app/v4.0.0/keytao-app-4.0.0-macos-arm64.dmg'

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

  const configuredEnv: Env = {
    BUCKET: bucket,
    STATS_INGEST_URL: 'https://keytao.rea.ink/api/stats/download',
    STATS_INGEST_SECRET: 'cdn-secret-value',
  }

  it('reports GET 200 installer downloads as web or app via waitUntil, including cached hits', async () => {
    const store = new Map<string, Response>()
    const edgeCache: EdgeCache = {
      async match(req) {
        return store.get(req.url)?.clone()
      },
      async put(req, res) {
        store.set(req.url, res.clone())
      },
    }
    bucket.get.mockResolvedValueOnce({
      size: 6,
      httpEtag: '"dmg-v4"',
      body: new Response('binary').body,
    })

    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    const firstCtx = makeCtx()
    const firstRes = await handleCdnRequest(
      new Request(installerUrl, { headers: { 'User-Agent': 'Mozilla/5.0 Safari/605.1.15' } }),
      configuredEnv,
      firstCtx.ctx,
      edgeCache,
      fetchMock
    )
    expect(firstRes.status).toBe(200)
    await firstCtx.flush()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://keytao.rea.ink/api/stats/download',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'X-Stats-Ingest-Secret': 'cdn-secret-value' }),
        body: JSON.stringify({ key: installerKey, client: 'web' }),
      })
    )

    // Second request comes from Edge Cache with App User-Agent and must also be counted.
    const secondCtx = makeCtx()
    const secondRes = await handleCdnRequest(
      new Request(installerUrl, { headers: { 'User-Agent': 'KeyTao-CDN-Client/1.0' } }),
      configuredEnv,
      secondCtx.ctx,
      edgeCache,
      fetchMock
    )
    expect(secondRes.status).toBe(200)
    expect(bucket.get).toHaveBeenCalledTimes(1)
    await secondCtx.flush()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock).toHaveBeenLastCalledWith(
      'https://keytao.rea.ink/api/stats/download',
      expect.objectContaining({
        body: JSON.stringify({ key: installerKey, client: 'app' }),
      })
    )
  })

  it('counts 206 starting at byte 0 and ignores 206 starting later', async () => {
    bucket.head.mockResolvedValue({ size: 2000, httpEtag: '"dmg-v4"' })
    bucket.get.mockImplementation(async () => ({
      size: 2000,
      httpEtag: '"dmg-v4"',
      body: new Response('chunk').body,
    }))
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))

    const fromZeroCtx = makeCtx()
    const fromZero = await handleCdnRequest(
      new Request(installerUrl, { headers: { Range: 'bytes=0-1023' } }),
      configuredEnv,
      fromZeroCtx.ctx,
      null,
      fetchMock
    )
    expect(fromZero.status).toBe(206)
    await fromZeroCtx.flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const laterCtx = makeCtx()
    const later = await handleCdnRequest(
      new Request(installerUrl, { headers: { Range: 'bytes=1024-1999' } }),
      configuredEnv,
      laterCtx.ctx,
      null,
      fetchMock
    )
    expect(later.status).toBe(206)
    await laterCtx.flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('skips 1-byte Range probes on larger files, sets an AbortSignal timeout, and cancels response body', async () => {
    bucket.head.mockResolvedValue({ size: 2000, httpEtag: '"dmg-v4"' })
    bucket.get.mockImplementation(async () => ({
      size: 2000,
      httpEtag: '"dmg-v4"',
      body: new Response('x').body,
    }))
    const cancelSpy = vi.fn().mockResolvedValue(undefined)
    const bodyStream = { cancel: cancelSpy } as unknown as ReadableStream<Uint8Array>
    const fetchMock = vi.fn().mockResolvedValue({ status: 502, body: bodyStream })

    // 1-byte probe (bytes=0-0 on 2000-byte file) must NOT trigger download reporting
    const probeCtx = makeCtx()
    const probeRes = await handleCdnRequest(
      new Request(installerUrl, { headers: { Range: 'bytes=0-0' } }),
      configuredEnv,
      probeCtx.ctx,
      null,
      fetchMock
    )
    expect(probeRes.status).toBe(206)
    expect(probeRes.headers.get('Content-Range')).toBe('bytes 0-0/2000')
    await probeCtx.flush()
    expect(fetchMock).not.toHaveBeenCalled()

    // Real first-chunk download reports once with AbortSignal and cancels ingest response body
    const realCtx = makeCtx()
    const realRes = await handleCdnRequest(
      new Request(installerUrl, { headers: { Range: 'bytes=0-1023' } }),
      configuredEnv,
      realCtx.ctx,
      null,
      fetchMock
    )
    expect(realRes.status).toBe(206)
    await realCtx.flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(cancelSpy).toHaveBeenCalledTimes(1)
  })

  it('skips HEAD, checksums, json, KeyTao-CDN-Sync, and missing secret', async () => {
    bucket.head.mockResolvedValue({ size: 100, httpEtag: '"e"' })
    bucket.get.mockImplementation(async () => ({
      size: 100,
      httpEtag: '"e"',
      body: new Response('payload').body,
    }))
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    const { ctx, flush } = makeCtx()

    await handleCdnRequest(new Request(installerUrl, { method: 'HEAD' }), configuredEnv, ctx, null, fetchMock)
    await handleCdnRequest(
      new Request('https://dl.keytao.rea.ink/releases/app/v4.0.0/keytao-app-4.0.0-macos-arm64.dmg.sha256'),
      configuredEnv,
      ctx,
      null,
      fetchMock
    )
    await handleCdnRequest(
      new Request('https://dl.keytao.rea.ink/releases/app/v4.0.0/SHA256SUMS'),
      configuredEnv,
      ctx,
      null,
      fetchMock
    )
    await handleCdnRequest(
      new Request('https://dl.keytao.rea.ink/releases/app/index.json'),
      configuredEnv,
      ctx,
      null,
      fetchMock
    )
    await handleCdnRequest(
      new Request(installerUrl, { headers: { 'User-Agent': 'KeyTao-CDN-Sync/1.0' } }),
      configuredEnv,
      ctx,
      null,
      fetchMock
    )
    // Missing secret skips reporting without breaking the download.
    const unconfiguredRes = await handleCdnRequest(
      new Request(installerUrl),
      { BUCKET: bucket },
      ctx,
      null,
      fetchMock
    )
    expect(unconfiguredRes.status).toBe(200)

    await flush()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('swallows site ingest errors and never breaks or delays the download', async () => {
    bucket.get.mockResolvedValueOnce({
      size: 9,
      httpEtag: '"dmg-v4"',
      body: new Response('installer').body,
    })
    const failingFetch = vi.fn().mockRejectedValue(new Error('site down'))
    const { ctx, flush } = makeCtx()

    const res = await handleCdnRequest(
      new Request(installerUrl),
      configuredEnv,
      ctx,
      null,
      failingFetch
    )
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('installer')
    await expect(flush()).resolves.toBeDefined()
    expect(failingFetch).toHaveBeenCalledTimes(1)
  })
})
