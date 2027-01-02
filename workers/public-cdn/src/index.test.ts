import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
const stats = {
  put: vi.fn(),
  list: vi.fn(),
}
const env: Env = { BUCKET: bucket, STATS: stats }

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

describe('public CDN Worker app download counts', () => {
  const installerUrl = 'https://dl.keytao.rea.ink/releases/app/v4.0.0/keytao-app-4.0.0-macos-arm64.dmg'
  const markFor = (client: string) =>
    new RegExp(`^stats/downloads/2027-01-03/${client}/v4\\.0\\.0/keytao-app-4\\.0\\.0-macos-arm64\\.dmg/[0-9a-f-]{36}$`)

  beforeEach(() => {
    // 16:30 UTC is already the next day in Shanghai.
    vi.useFakeTimers({ now: new Date('2027-01-02T16:30:00Z'), toFake: ['Date'] })
    bucket.head.mockResolvedValue({ size: 2000, httpEtag: '"dmg-v4"' })
    bucket.get.mockImplementation(async () => ({
      size: 2000,
      httpEtag: '"dmg-v4"',
      body: new Response('installer').body,
    }))
    stats.put.mockResolvedValue({})
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function download(url: string, init?: RequestInit, edgeCache: EdgeCache | null = null) {
    const tasks: Promise<unknown>[] = []
    const response = await handleCdnRequest(
      new Request(url, init),
      env,
      { waitUntil: promise => tasks.push(promise) },
      edgeCache
    )
    await Promise.all(tasks)
    return response
  }

  it('marks full downloads from web and app on the Shanghai day, cached ones included', async () => {
    const store = new Map<string, Response>()
    const edgeCache: EdgeCache = {
      match: async req => store.get(req.url)?.clone(),
      put: async (req, res) => void store.set(req.url, res.clone()),
    }
    await download(installerUrl, { headers: { 'User-Agent': 'Mozilla/5.0 Safari/605.1.15' } }, edgeCache)
    await download(installerUrl, { headers: { 'User-Agent': 'KeyTao-CDN-Client/1.0' } }, edgeCache)

    expect(bucket.get).toHaveBeenCalledTimes(1)
    expect(stats.put.mock.calls.map(([key]) => key)).toEqual([
      expect.stringMatching(markFor('web')),
      expect.stringMatching(markFor('app')),
    ])
  })

  it('counts a ranged download once, at its first part, and ignores probes', async () => {
    for (const range of ['bytes=0-0', 'bytes=1024-1999']) {
      expect((await download(installerUrl, { headers: { Range: range } })).status).toBe(206)
    }
    expect(stats.put).not.toHaveBeenCalled()
    await download(installerUrl, { headers: { Range: 'bytes=0-1023' } })
    expect(stats.put).toHaveBeenCalledTimes(1)
  })

  it('skips HEAD, checksums, json and our own sync', async () => {
    await download(installerUrl, { method: 'HEAD' })
    await download(`${installerUrl}.sha256`)
    await download('https://dl.keytao.rea.ink/releases/app/v4.0.0/SHA256SUMS')
    await download('https://dl.keytao.rea.ink/releases/app/index.json')
    await download(installerUrl, { headers: { 'User-Agent': 'KeyTao-CDN-Sync/1.0' } })
    expect(stats.put).not.toHaveBeenCalled()
  })

  it('never breaks a download when the mark cannot be written', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    stats.put.mockRejectedValue(new Error('storage down'))
    const response = await download(installerUrl)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('installer')
  })

  it('gives the counts of one day to the site only', async () => {
    const countsUrl = 'https://dl.keytao.rea.ink/stats/downloads?day=2027-01-03'
    const configured: Env = { ...env, STATS_INGEST_SECRET: 'cdn-secret-value' }
    const read = (url: string, secret?: string, on: Env = configured) =>
      handleCdnRequest(
        new Request(url, { headers: secret ? { 'X-Stats-Ingest-Secret': secret } : {} }), on, undefined, null)

    expect((await read(countsUrl)).status).toBe(404)
    expect((await read(countsUrl, 'wrong')).status).toBe(404)
    expect((await read(countsUrl, 'cdn-secret-value', env)).status).toBe(404)
    expect((await read('https://dl.keytao.rea.ink/stats/downloads?day=2027', 'cdn-secret-value')).status).toBe(400)
    expect(stats.list).not.toHaveBeenCalled()
    expect(normalizeObjectKey('/stats/downloads/2027-01-03/web/v4.0.0/a.dmg/1')).toBeNull()

    const prefix = 'stats/downloads/2027-01-03/'
    stats.list
      .mockResolvedValueOnce({
        objects: [{ key: `${prefix}app/v4.0.0/a.dmg/1` }, { key: `${prefix}web/v4.0.0/a.dmg/2` }],
        truncated: true,
        cursor: 'next',
      })
      .mockResolvedValueOnce({ objects: [{ key: `${prefix}web/v4.0.0/a.dmg/3` }], truncated: false })
    const response = await read(countsUrl, 'cdn-secret-value')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toEqual({
      day: '2027-01-03',
      downloads: [
        { client: 'app', key: 'releases/app/v4.0.0/a.dmg', count: 1 },
        { client: 'web', key: 'releases/app/v4.0.0/a.dmg', count: 2 },
      ],
    })
    expect(stats.list).toHaveBeenLastCalledWith({ prefix, cursor: 'next' })
  })
})
