import { createHash } from 'crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'fs/promises'
import { join } from 'path'
import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit } from '@/lib/rateLimit'

const MAX_DOWNLOAD_URL_LENGTH = 2048
const MAX_DOWNLOAD_REDIRECTS = 20
const MAX_CACHEABLE_BYTES = 50 * 1024 * 1024
const CACHE_TTL_MS = 6 * 60 * 60 * 1000
const UPSTREAM_TIMEOUT_MS = 20_000
const CACHE_DIR = '/tmp/keytao-download-cache'

const GITHUB_KEYTAO_PREFIX = 'https://github.com/xkinput/KeyTao/releases/download/'
const GITEE_KEYTAO_PREFIX = 'https://gitee.com/xkinput/KeyTao/releases/download/'

const DOWNLOAD_PREFIXES = [
  GITHUB_KEYTAO_PREFIX,
  'https://github.com/hugh7007/xmjd6-rere/releases/download/',
  'https://github.com/wzxmer/rime-txjx/releases/download/',
  'https://github.com/pingshunhuangalex/rime-keydo/releases/download/',
  GITEE_KEYTAO_PREFIX,
]
const REDIRECT_ORIGINS = new Set([
  'https://github.com',
  'https://gitee.com',
  'https://foruda.gitee.com',
  'https://objects.githubusercontent.com',
  'https://release-assets.githubusercontent.com',
])
const REDIRECT_STATUSES = [301, 302, 303, 307, 308]

class RedirectSecurityError extends Error {}

interface CacheEntry {
  filePath: string
  size: number
  expiresAt: number
}

const downloadCacheIndex = new Map<string, CacheEntry>()

function clientKey(request: NextRequest) {
  const forwardedFor = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return forwardedFor || request.headers.get('x-real-ip')?.trim() || 'unknown'
}

function mirrorFallbackUrl(parsedUrl: URL): URL | null {
  const raw = parsedUrl.toString()
  if (raw.startsWith(GITHUB_KEYTAO_PREFIX)) {
    return new URL(GITEE_KEYTAO_PREFIX + raw.slice(GITHUB_KEYTAO_PREFIX.length))
  }
  if (raw.startsWith(GITEE_KEYTAO_PREFIX)) {
    return new URL(GITHUB_KEYTAO_PREFIX + raw.slice(GITEE_KEYTAO_PREFIX.length))
  }
  return null
}

async function fetchDownloadOnce(url: URL): Promise<Response> {
  for (let redirects = 0; redirects <= MAX_DOWNLOAD_REDIRECTS; redirects++) {
    const response = await fetch(url.toString(), {
      redirect: 'manual',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      headers: { 'User-Agent': 'KeyTao-Next' },
    })
    if (!REDIRECT_STATUSES.includes(response.status)) {
      return response
    }

    const location = response.headers.get('Location')
    // Next.js tees fetch response bodies, so cancellation can wait on the other branch.
    void response.body?.cancel().catch(() => undefined)
    if (!location || !URL.canParse(location, url)) {
      throw new RedirectSecurityError('Download redirect has an invalid location')
    }

    const target = new URL(location, url)
    if (target.protocol !== 'https:' || target.username || target.password || !REDIRECT_ORIGINS.has(target.origin)) {
      throw new RedirectSecurityError('Download redirect has an invalid destination')
    }
    url = target
  }

  throw new RedirectSecurityError('Too many download redirects')
}

async function fetchDownloadWithFallback(parsedUrl: URL): Promise<Response> {
  const fallback = mirrorFallbackUrl(parsedUrl)
  const candidates = fallback ? [parsedUrl, fallback] : [parsedUrl]
  let lastError: unknown = null

  for (const candidate of candidates) {
    try {
      const response = await fetchDownloadOnce(candidate)
      if (response.ok) return response
      void response.body?.cancel().catch(() => undefined)
      lastError = new Error(`Failed to download file: ${response.status}`)
    } catch (err) {
      if (err instanceof RedirectSecurityError) throw err
      lastError = err
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Failed to download file')
}

function cachePathFor(rawUrl: string): string {
  const key = createHash('sha256').update(rawUrl).digest('hex')
  return join(CACHE_DIR, `${key}.zip`)
}

async function writeCache(rawUrl: string, data: Buffer): Promise<void> {
  if (data.byteLength === 0 || data.byteLength > MAX_CACHEABLE_BYTES) return
  try {
    await mkdir(CACHE_DIR, { recursive: true })
    const finalPath = cachePathFor(rawUrl)
    const tmpPath = `${finalPath}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmpPath, data)
    await rename(tmpPath, finalPath).catch(async () => {
      await unlink(tmpPath).catch(() => undefined)
    })
    downloadCacheIndex.set(rawUrl, {
      filePath: finalPath,
      size: data.byteLength,
      expiresAt: Date.now() + CACHE_TTL_MS,
    })
  } catch {
    // Non-fatal cache write error
  }
}

function zipResponse(body: BodyInit, fileName: string, contentLength?: number | string | null) {
  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=3600',
      ...(contentLength ? { 'Content-Length': String(contentLength) } : {}),
    },
  })
}

export async function GET(request: NextRequest) {
  try {
    const { allowed, retryAfterMs } = checkRateLimit(`install:download:${clientKey(request)}`)
    if (!allowed) {
      return NextResponse.json(
        { error: 'Too many requests', retryAfterMs },
        {
          status: 429,
          headers: { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) },
        }
      )
    }

    const url = request.nextUrl.searchParams.get('url')

    if (!url) {
      return NextResponse.json(
        { error: 'Missing url parameter' },
        { status: 400 }
      )
    }

    if (url.length > MAX_DOWNLOAD_URL_LENGTH) {
      return NextResponse.json(
        { error: 'URL too long' },
        { status: 400 }
      )
    }

    let parsedUrl: URL
    try {
      parsedUrl = new URL(url)
    } catch {
      return NextResponse.json(
        { error: 'Invalid download URL' },
        { status: 400 }
      )
    }

    const downloadPath = parsedUrl.origin + parsedUrl.pathname
    if (
      parsedUrl.protocol !== 'https:' ||
      parsedUrl.username ||
      parsedUrl.password ||
      parsedUrl.port ||
      /\.\.|%2e|\\/i.test(url) ||
      url !== parsedUrl.toString() ||
      !DOWNLOAD_PREFIXES.some((prefix) => downloadPath.startsWith(prefix))
    ) {
      return NextResponse.json(
        { error: 'Invalid download URL' },
        { status: 400 }
      )
    }

    const fileName = decodeURIComponent(parsedUrl.pathname.split('/').pop() || 'download.zip')
      .replace(/[^A-Za-z0-9._-]/g, '_')
      .slice(0, 120) || 'download.zip'

    const canonicalUrl = parsedUrl.toString()
    const cacheHit = downloadCacheIndex.get(canonicalUrl)
    if (cacheHit && cacheHit.expiresAt > Date.now()) {
      try {
        const cached = await readFile(cacheHit.filePath)
        return zipResponse(new Uint8Array(cached), fileName, cached.byteLength)
      } catch {
        downloadCacheIndex.delete(canonicalUrl)
      }
    }

    const response = await fetchDownloadWithFallback(parsedUrl)
    const upstreamLength = Number(response.headers.get('Content-Length') || 0)
    if (upstreamLength > 0 && upstreamLength <= MAX_CACHEABLE_BYTES) {
      const bytes = Buffer.from(await response.arrayBuffer())
      void writeCache(canonicalUrl, bytes)
      return zipResponse(new Uint8Array(bytes), fileName, bytes.byteLength)
    }

    return zipResponse(response.body as BodyInit, fileName, response.headers.get('Content-Length'))
  } catch (error) {
    console.error('Download error:', error)
    return NextResponse.json(
      { error: 'Failed to download file' },
      { status: 500 }
    )
  }
}
