export interface ByteRange {
  offset: number
  length: number
}

export interface R2ObjectMeta {
  size: number
  httpEtag?: string
  uploaded?: Date
  checksums?: { sha256?: ArrayBuffer }
  httpMetadata?: {
    contentType?: string
    cacheControl?: string
    contentDisposition?: string
  }
  customMetadata?: Record<string, string>
  range?: { offset?: number; length?: number; suffix?: number }
}

export type R2ObjectBody = R2ObjectMeta & {
  body: ReadableStream<Uint8Array> | null
}

export interface R2GetOptions {
  range?: { offset: number; length?: number } | { suffix: number }
}

export interface Env {
  BUCKET: {
    head(key: string): Promise<R2ObjectMeta | null>
    get(key: string, options?: R2GetOptions): Promise<R2ObjectBody | null>
  }
  /** The same bucket, used only for the download marks under stats/. */
  STATS?: {
    put(key: string, value: string): Promise<unknown>
    list(options: { prefix: string; cursor?: string }): Promise<{
      objects: { key: string }[]
      truncated: boolean
      cursor?: string
    }>
  }
  STATS_INGEST_SECRET?: string
}

export interface EdgeCache {
  match(request: Request): Promise<Response | undefined>
  put(request: Request, response: Response): Promise<void>
}

export interface ExecutionCtx {
  waitUntil(promise: Promise<unknown>): void
}

const MUTABLE_MANIFEST_KEYS = new Set([
  'releases/app/index.json',
  'schemes/manifest.json',
])

const MANIFEST_CACHE_CONTROL = 'public, max-age=300, s-maxage=300, stale-while-revalidate=600'
const MARKET_PREVIEW_INDEX_KEY = 'market/previews/index.json'
const MARKET_PREVIEW_INDEX_CACHE_CONTROL = 'public, max-age=60, s-maxage=60, stale-while-revalidate=120'
const MARKET_CACHE_CONTROL = 'public, max-age=3600, s-maxage=3600'
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, s-maxage=31536000, immutable'

const MARKET_PREVIEW_PICTURE_PATTERN =
  /^market\/previews\/[A-Za-z0-9_-]{8,64}\/[0-9a-f]{16}-r[1-9]\d{0,2}\/(?:card|pc-light|pc-dark|phone-light|phone-dark|letters-light|letters-dark|numbers-light|numbers-dark|symbols-light|symbols-dark)\.webp$/

const MARKET_KEY_PATTERN =
  /^market\/(?:(?:themes|keyboards)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json|schemes\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.zip|pictures\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:-480)?\.(?:jpg|png))$/

const MEDIA_KEY_PATTERN =
  /^media\/[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?\/[a-z0-9.-]+\.mp4$/

// One empty object per counted download: stats/downloads/<Shanghai day>/<client>/<tag>/<file>/<uuid>.
// The edge often cannot connect to the site in mainland China, so the site reads the counts from here.
const DOWNLOAD_STATS_PREFIX = 'stats/downloads/'
const APP_INSTALLER_PREFIX = 'releases/app/'
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000
const APP_INSTALLER_KEY_PATTERN =
  /^releases\/app\/v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?\/[^/]+\.(?:dmg|exe|deb|rpm|apk|ipa)$/i

export function isAppInstallerKey(key: string): boolean {
  return APP_INSTALLER_KEY_PATTERN.test(key)
}

export function classifyDownloadClient(userAgent: string | null): 'app' | 'web' | null {
  const ua = userAgent ?? ''
  if (/KeyTao-CDN-Sync/i.test(ua)) return null
  if (/KeyTao-CDN-Client/i.test(ua)) return 'app'
  return 'web'
}

function maybeCountAppDownload(
  request: Request,
  key: string,
  response: Response,
  env: Env,
  ctx?: ExecutionCtx
): void {
  const stats = env.STATS
  if (!stats || request.method !== 'GET' || !isAppInstallerKey(key)) return

  if (response.status === 206) {
    const contentRange = response.headers.get('Content-Range')?.trim() ?? ''
    const match = /^bytes 0-(\d+)\/(\d+|\*)$/i.exec(contentRange)
    if (!match) return
    const end = Number(match[1])
    const total = match[2] === '*' ? null : Number(match[2])
    // Skip 1-byte Range probes (e.g. bytes=0-0) on files larger than 1 byte.
    if (end === 0 && (total === null || total > 1)) return
  } else if (response.status !== 200) {
    return
  }

  const client = classifyDownloadClient(request.headers.get('User-Agent'))
  if (!client) return

  const day = new Date(Date.now() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10)
  const mark = `${DOWNLOAD_STATS_PREFIX}${day}/${client}/${key.slice(APP_INSTALLER_PREFIX.length)}/${crypto.randomUUID()}`
  const task = Promise.resolve()
    .then(() => stats.put(mark, ''))
    .catch(() => console.warn('download count lost'))
  ctx?.waitUntil(task)
}

async function sha256Hex(value: string): Promise<string> {
  return hexFromBuffer(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))) ?? ''
}

/** GET /stats/downloads?day=YYYY-MM-DD, for the site only: counts per installer and client on that day. */
async function handleDownloadCounts(request: Request, env: Env, url: URL): Promise<Response> {
  const headers = { 'Cache-Control': 'no-store' }
  const secret = env.STATS_INGEST_SECRET?.trim()
  const provided = request.headers.get('X-Stats-Ingest-Secret')
  if (!env.STATS || !secret || !provided || (await sha256Hex(provided)) !== (await sha256Hex(secret))) {
    return new Response('Not found', { status: 404, headers })
  }
  const day = url.searchParams.get('day') ?? ''
  if (request.method !== 'GET' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    return new Response('Bad request', { status: 400, headers })
  }

  const prefix = `${DOWNLOAD_STATS_PREFIX}${day}/`
  const counts = new Map<string, number>()
  let cursor: string | undefined
  do {
    const page = await env.STATS.list({ prefix, cursor })
    for (const { key } of page.objects) {
      const group = key.slice(prefix.length, key.lastIndexOf('/'))
      counts.set(group, (counts.get(group) ?? 0) + 1)
    }
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)

  const downloads = Array.from(counts, ([group, count]) => {
    const slash = group.indexOf('/')
    return { client: group.slice(0, slash), key: APP_INSTALLER_PREFIX + group.slice(slash + 1), count }
  })
  return Response.json({ day, downloads }, { headers })
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, If-None-Match, If-Modified-Since, Accept',
  'Access-Control-Expose-Headers':
    'Accept-Ranges, Content-Length, Content-Range, Content-Type, ETag, Last-Modified, X-Checksum-Sha256',
  'Access-Control-Max-Age': '86400',
}

function withCors(response: Response): Response {
  for (const [header, value] of Object.entries(CORS_HEADERS)) {
    response.headers.set(header, value)
  }
  response.headers.set('X-Content-Type-Options', 'nosniff')
  return response
}

export function normalizeObjectKey(pathname: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (!decoded.startsWith('/') || decoded.includes('\\') || decoded.includes('\0')) {
    return null
  }
  const key = decoded.slice(1)
  if (!key || key.endsWith('/') || key.includes('//')) {
    return null
  }
  const segments = key.split('/')
  if (
    segments.some(
      segment =>
        !segment ||
        segment === '.' ||
        segment === '..' ||
        /[\u0000-\u001f\u007f]/.test(segment)
    )
  ) {
    return null
  }
  if (
    !key.startsWith('releases/app/') &&
    !key.startsWith('schemes/') &&
    key !== MARKET_PREVIEW_INDEX_KEY &&
    !MARKET_PREVIEW_PICTURE_PATTERN.test(key) &&
    !MARKET_KEY_PATTERN.test(key) &&
    !MEDIA_KEY_PATTERN.test(key)
  ) {
    return null
  }
  return key
}

export function inferContentType(key: string): string {
  const lower = key.toLowerCase()
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.mp4')) return 'video/mp4'
  if (lower.endsWith('.zip')) return 'application/zip'
  if (lower.endsWith('.dmg')) return 'application/x-apple-diskimage'
  if (lower.endsWith('.exe')) return 'application/vnd.microsoft.portable-executable'
  if (lower.endsWith('.deb')) return 'application/vnd.debian.binary-package'
  if (lower.endsWith('.rpm')) return 'application/x-rpm'
  if (lower.endsWith('.apk')) return 'application/vnd.android.package-archive'
  if (lower.endsWith('.ipa')) return 'application/octet-stream'
  if (lower.endsWith('.7z')) return 'application/x-7z-compressed'
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) return 'application/gzip'
  if (lower.endsWith('.tar.xz')) return 'application/x-xz'
  if (lower.endsWith('.gram') || lower.endsWith('.safetensors')) return 'application/octet-stream'
  return 'application/octet-stream'
}

function contentDisposition(filename: string): string {
  const safe = filename.replace(/[\u0000-\u001f\u007f]/g, '')
  const fallback = safe.replace(/[^\x20-\x7e]|["\\]/g, '_')
  const encoded = encodeURIComponent(safe).replace(
    /[!'()*]/g,
    char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  )
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

function hexFromBuffer(buffer?: ArrayBuffer): string | null {
  if (!buffer || buffer.byteLength === 0) return null
  return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('')
}

function etagMatches(ifNoneMatch: string | null, etag: string | undefined): boolean {
  if (!ifNoneMatch || !etag) return false
  const trimmed = ifNoneMatch.trim()
  if (trimmed === '*') return true
  const normalize = (tag: string) => tag.trim().replace(/^W\//i, '')
  const target = normalize(etag)
  return trimmed.split(',').some(candidate => normalize(candidate) === target)
}

export type ParsedRange =
  | { kind: 'none' }
  | { kind: 'invalid' }
  | { kind: 'offset'; offset: number; length?: number }
  | { kind: 'suffix'; suffix: number }

export function parseRangeHeader(value: string | null): ParsedRange {
  if (!value) return { kind: 'none' }
  const trimmed = value.trim()
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed)
  if (!match) return { kind: 'invalid' }
  const [, startRaw, endRaw] = match
  if (!startRaw && !endRaw) return { kind: 'invalid' }
  if (!startRaw) {
    const suffix = Number(endRaw)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: 'invalid' }
    return { kind: 'suffix', suffix }
  }
  const start = Number(startRaw)
  if (!Number.isSafeInteger(start) || start < 0) return { kind: 'invalid' }
  if (!endRaw) {
    return { kind: 'offset', offset: start }
  }
  const end = Number(endRaw)
  if (!Number.isSafeInteger(end) || end < start) return { kind: 'invalid' }
  return { kind: 'offset', offset: start, length: end - start + 1 }
}

function buildObjectHeaders(key: string, meta: R2ObjectMeta): Headers {
  const headers = new Headers()
  const isManifest = MUTABLE_MANIFEST_KEYS.has(key)
  const isPreviewIndex = key === MARKET_PREVIEW_INDEX_KEY
  const isPreviewPicture = MARKET_PREVIEW_PICTURE_PATTERN.test(key)
  const isMarket = key.startsWith('market/')
  const isMedia = MEDIA_KEY_PATTERN.test(key)
  headers.set(
    'Content-Type',
    isMarket || isMedia ? inferContentType(key) : meta.httpMetadata?.contentType || inferContentType(key)
  )
  headers.set(
    'Cache-Control',
    isPreviewIndex
      ? MARKET_PREVIEW_INDEX_CACHE_CONTROL
      : isMarket
        ? MARKET_CACHE_CONTROL
        : isMedia
          ? IMMUTABLE_CACHE_CONTROL
          : meta.httpMetadata?.cacheControl || (isManifest ? MANIFEST_CACHE_CONTROL : IMMUTABLE_CACHE_CONTROL)
  )
  headers.set('Accept-Ranges', 'bytes')
  if (meta.httpEtag) {
    headers.set('ETag', meta.httpEtag)
  }
  if (meta.uploaded instanceof Date && !Number.isNaN(meta.uploaded.getTime())) {
    headers.set('Last-Modified', meta.uploaded.toUTCString())
  }
  const sha256 =
    hexFromBuffer(meta.checksums?.sha256) ||
    (meta.customMetadata?.sha256 && /^[0-9a-f]{64}$/i.test(meta.customMetadata.sha256)
      ? meta.customMetadata.sha256.toLowerCase()
      : null)
  if (sha256) {
    headers.set('X-Checksum-Sha256', sha256)
  }
  if (key.startsWith('market/pictures/') || isPreviewPicture || isMedia) {
    headers.set('Content-Disposition', 'inline')
  } else if (!isManifest && !isPreviewIndex && !key.toLowerCase().endsWith('.json')) {
    const basename = key.slice(key.lastIndexOf('/') + 1)
    headers.set(
      'Content-Disposition',
      isMarket ? contentDisposition(basename) : meta.httpMetadata?.contentDisposition || contentDisposition(basename)
    )
  }
  return headers
}

function resolveDefaultEdgeCache(): EdgeCache | null {
  const globalCaches = (globalThis as unknown as { caches?: { default?: EdgeCache } }).caches
  return globalCaches?.default ?? null
}

export async function handleCdnRequest(
  request: Request,
  env: Env,
  ctx?: ExecutionCtx,
  edgeCache: EdgeCache | null = resolveDefaultEdgeCache()
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return withCors(new Response(null, { status: 204 }))
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const notAllowed = new Response('Method not allowed', {
      status: 405,
      headers: { Allow: 'GET, HEAD, OPTIONS' },
    })
    return withCors(notAllowed)
  }

  const url = new URL(request.url)
  if (url.pathname === '/healthz') {
    return withCors(
      new Response(request.method === 'HEAD' ? null : 'ok', {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      })
    )
  }

  if (url.pathname === '/stats/downloads') return handleDownloadCounts(request, env, url)

  const key = normalizeObjectKey(url.pathname)
  if (!key) {
    return withCors(
      new Response(request.method === 'HEAD' ? null : 'Not found', {
        status: 404,
        headers: { 'Cache-Control': 'public, max-age=60' },
      })
    )
  }

  const rangeHeader = request.headers.get('Range')
  const parsedRange = parseRangeHeader(rangeHeader)
  if (parsedRange.kind === 'invalid') {
    const head = await env.BUCKET.head(key)
    if (!head) {
      return withCors(new Response(request.method === 'HEAD' ? null : 'Not found', { status: 404 }))
    }
    return withCors(
      new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${head.size}` },
      })
    )
  }

  const canUseEdgeCache =
    edgeCache !== null && parsedRange.kind === 'none' && !request.headers.has('If-None-Match')
  const cacheKey = canUseEdgeCache ? new Request(url.origin + url.pathname, { method: 'GET' }) : null

  if (cacheKey && edgeCache) {
    const cached = await edgeCache.match(cacheKey)
    if (cached) {
      if (request.method === 'HEAD') {
        return withCors(new Response(null, { status: cached.status, headers: cached.headers }))
      }
      const response = withCors(
        new Response(cached.body, { status: cached.status, headers: cached.headers })
      )
      maybeCountAppDownload(request, key, response, env, ctx)
      return response
    }
  }

  if (request.method === 'HEAD' && parsedRange.kind === 'none') {
    const meta = await env.BUCKET.head(key)
    if (!meta) {
      return withCors(
        new Response(null, {
          status: 404,
          headers: { 'Cache-Control': 'public, max-age=60' },
        })
      )
    }
    const headers = buildObjectHeaders(key, meta)
    headers.set('Content-Length', String(meta.size))
    if (etagMatches(request.headers.get('If-None-Match'), meta.httpEtag)) {
      return withCors(new Response(null, { status: 304, headers }))
    }
    return withCors(new Response(null, { status: 200, headers }))
  }

  if (parsedRange.kind !== 'none') {
    const meta = await env.BUCKET.head(key)
    if (!meta) {
      return withCors(new Response(request.method === 'HEAD' ? null : 'Not found', { status: 404 }))
    }
    let start = 0
    let end = meta.size - 1
    if (parsedRange.kind === 'offset') {
      if (parsedRange.offset >= meta.size) {
        return withCors(
          new Response(null, {
            status: 416,
            headers: { 'Content-Range': `bytes */${meta.size}` },
          })
        )
      }
      start = parsedRange.offset
      if (parsedRange.length !== undefined) {
        end = Math.min(meta.size - 1, start + parsedRange.length - 1)
      }
    } else {
      if (meta.size === 0) {
        return withCors(
          new Response(null, {
            status: 416,
            headers: { 'Content-Range': 'bytes */0' },
          })
        )
      }
      const len = Math.min(meta.size, parsedRange.suffix)
      start = meta.size - len
      end = meta.size - 1
    }
    const sliceLength = end - start + 1
    const headers = buildObjectHeaders(key, meta)
    headers.set('Content-Range', `bytes ${start}-${end}/${meta.size}`)
    headers.set('Content-Length', String(sliceLength))
    if (request.method === 'HEAD') {
      return withCors(new Response(null, { status: 206, headers }))
    }
    const object = await env.BUCKET.get(key, { range: { offset: start, length: sliceLength } })
    if (!object) {
      return withCors(new Response('Not found', { status: 404 }))
    }
    const partialResponse = withCors(new Response(object.body, { status: 206, headers }))
    maybeCountAppDownload(request, key, partialResponse, env, ctx)
    return partialResponse
  }

  const object = await env.BUCKET.get(key)
  if (!object) {
    return withCors(
      new Response('Not found', {
        status: 404,
        headers: { 'Cache-Control': 'public, max-age=60' },
      })
    )
  }

  const headers = buildObjectHeaders(key, object)
  headers.set('Content-Length', String(object.size))

  if (etagMatches(request.headers.get('If-None-Match'), object.httpEtag)) {
    return withCors(new Response(null, { status: 304, headers }))
  }

  const response = withCors(new Response(object.body, { status: 200, headers }))
  maybeCountAppDownload(request, key, response, env, ctx)
  if (cacheKey && edgeCache) {
    const toCache = response.clone()
    const putPromise = edgeCache.put(cacheKey, toCache).catch(() => {})
    if (ctx) {
      ctx.waitUntil(putPromise)
    } else {
      await putPromise
    }
  }
  return response
}

const worker = {
  async fetch(request: Request, env: Env, ctx?: ExecutionCtx): Promise<Response> {
    try {
      return await handleCdnRequest(request, env, ctx)
    } catch {
      return withCors(
        new Response('CDN storage request failed', {
          status: 502,
          headers: { 'Cache-Control': 'no-store' },
        })
      )
    }
  },
}

export default worker
