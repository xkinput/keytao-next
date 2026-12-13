import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit } from '@/lib/rateLimit'

const MAX_DOWNLOAD_URL_LENGTH = 2048
const MAX_DOWNLOAD_REDIRECTS = 20
const DOWNLOAD_PREFIXES = [
  'https://github.com/xkinput/KeyTao/releases/download/',
  'https://github.com/hugh7007/xmjd6-rere/releases/download/',
  'https://github.com/wzxmer/rime-txjx/releases/download/',
  'https://github.com/pingshunhuangalex/rime-keydo/releases/download/',
  'https://gitee.com/xkinput/KeyTao/releases/download/',
]
const REDIRECT_ORIGINS = new Set([
  'https://github.com',
  'https://gitee.com',
  'https://foruda.gitee.com',
  'https://objects.githubusercontent.com',
  'https://release-assets.githubusercontent.com',
])
const REDIRECT_STATUSES = [301, 302, 303, 307, 308]

function clientKey(request: NextRequest) {
  const forwardedFor = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return forwardedFor || request.headers.get('x-real-ip')?.trim() || 'unknown'
}

async function fetchDownload(url: URL): Promise<Response> {
  for (let redirects = 0; redirects <= MAX_DOWNLOAD_REDIRECTS; redirects++) {
    const response = await fetch(url.toString(), {
      redirect: 'manual',
      headers: { 'User-Agent': 'KeyTao-Next' },
    })
    if (!REDIRECT_STATUSES.includes(response.status)) {
      return response
    }

    const location = response.headers.get('Location')
    // Next.js tees fetch response bodies, so cancellation can wait on the other branch.
    void response.body?.cancel().catch(() => undefined)
    if (!location || !URL.canParse(location, url)) {
      throw new Error('Download redirect has an invalid location')
    }

    const target = new URL(location, url)
    if (target.protocol !== 'https:' || target.username || target.password || !REDIRECT_ORIGINS.has(target.origin)) {
      throw new Error('Download redirect has an invalid destination')
    }
    url = target
  }

  throw new Error('Too many download redirects')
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

    const response = await fetchDownload(parsedUrl)

    if (!response.ok) {
      throw new Error(`Failed to download file: ${response.status}`)
    }

    const upstreamLength = response.headers.get('Content-Length')
    const fileName = decodeURIComponent(parsedUrl.pathname.split('/').pop() || 'download.zip')
      .replace(/[^A-Za-z0-9._-]/g, '_')
      .slice(0, 120) || 'download.zip'

    return new NextResponse(response.body, {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Access-Control-Allow-Origin': '*',
        ...(upstreamLength ? { 'Content-Length': upstreamLength } : {}),
      },
    })
  } catch (error) {
    console.error('Download error:', error)
    return NextResponse.json(
      { error: 'Failed to download file' },
      { status: 500 }
    )
  }
}
