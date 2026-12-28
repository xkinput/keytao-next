import { NextRequest, NextResponse } from 'next/server'
import { fetchCdnKeytaoSchemeRelease } from '@/lib/appReleases'
import { extractKeytaoDownloadInfo, findUniversalKeytaoAsset, type ReleaseAssetLike } from '@/lib/releaseAssets'

const NO_CACHE_HEADERS = { 'Cache-Control': 'no-cache' } as const

interface ReleaseAssetWithSize extends ReleaseAssetLike {
  size?: unknown
}

interface PlatformRelease {
  version: string
  downloadUrl: string | null
  downloadUrls: Record<string, string>
  publishedAt?: string
  size?: number | null
  sha256?: string | null
}

interface SourceRelease extends PlatformRelease {
  name: string
  publishedAt: string
  body: string
}

function extractUniversalAssetSize(assets: readonly ReleaseAssetWithSize[]): number | null {
  const universal = findUniversalKeytaoAsset(assets)
  return typeof universal?.size === 'number' && universal.size > 0 ? universal.size : null
}

function buildUniversalUrls(url: string): Record<string, string> {
  return {
    macos: url,
    windows: url,
    linux: url,
    android: url,
    ios: url,
  }
}

async function fetchCdnRelease(): Promise<
  (SourceRelease & { fallbackUrl: string | null; giteeFallbackUrl: string | null }) | null
> {
  const cdn = await fetchCdnKeytaoSchemeRelease()
  if (!cdn) return null
  return {
    version: cdn.version,
    name: cdn.name,
    publishedAt: cdn.publishedAt,
    body: cdn.body,
    downloadUrl: cdn.url,
    downloadUrls: buildUniversalUrls(cdn.url),
    size: cdn.size,
    sha256: cdn.sha256,
    fallbackUrl: cdn.fallbackUrl,
    giteeFallbackUrl: cdn.giteeFallbackUrl,
  }
}

async function fetchGithubRelease(): Promise<SourceRelease | null> {
  try {
    const res = await fetch(
      'https://api.github.com/repos/xkinput/KeyTao/releases/latest',
      {
        headers: { Accept: 'application/vnd.github.v3+json', 'User-Agent': 'KeyTao-Next' },
        next: { revalidate: 600 },
        signal: AbortSignal.timeout(5000),
      }
    )
    if (!res.ok) return null
    const data = await res.json()
    const assets: ReleaseAssetWithSize[] = Array.isArray(data.assets) ? data.assets : []
    const { downloadUrl, downloadUrls } = extractKeytaoDownloadInfo(assets)
    return {
      version: data.tag_name ?? '',
      name: data.name ?? '',
      publishedAt: data.published_at ?? '',
      body: data.body ?? '',
      downloadUrl,
      downloadUrls,
      size: extractUniversalAssetSize(assets),
    }
  } catch {
    return null
  }
}

async function fetchGiteeRelease(): Promise<SourceRelease | null> {
  try {
    const res = await fetch(
      'https://gitee.com/api/v5/repos/xkinput/KeyTao/releases/latest',
      {
        headers: { 'User-Agent': 'KeyTao-Next' },
        next: { revalidate: 600 },
        signal: AbortSignal.timeout(5000),
      }
    )
    if (!res.ok) return null
    const data = await res.json()
    const assets: ReleaseAssetWithSize[] = Array.isArray(data.assets) ? data.assets : []
    const { downloadUrl, downloadUrls } = extractKeytaoDownloadInfo(assets)
    return {
      version: data.tag_name ?? '',
      name: data.name ?? '',
      publishedAt: data.created_at ?? '',
      body: data.body ?? '',
      downloadUrl,
      downloadUrls,
      size: extractUniversalAssetSize(assets),
    }
  } catch {
    return null
  }
}

export async function GET(req: NextRequest) {
  const platform = req.nextUrl.searchParams.get('platform')

  if (platform === 'cdn') {
    const cdn = await fetchCdnRelease()
    if (!cdn) {
      return NextResponse.json({ error: 'Failed to fetch CDN release' }, { status: 502 })
    }
    return NextResponse.json(
      {
        version: cdn.version,
        name: cdn.name,
        publishedAt: cdn.publishedAt,
        body: cdn.body,
        downloadUrl: cdn.downloadUrl,
        downloadUrls: cdn.downloadUrls,
        size: cdn.size,
        sha256: cdn.sha256,
      },
      { headers: NO_CACHE_HEADERS }
    )
  }

  if (platform === 'github') {
    const github = await fetchGithubRelease()
    if (!github) {
      return NextResponse.json({ error: 'Failed to fetch GitHub release' }, { status: 502 })
    }
    return NextResponse.json(
      {
        version: github.version,
        name: github.name,
        publishedAt: github.publishedAt,
        body: github.body,
        downloadUrl: github.downloadUrl,
        downloadUrls: github.downloadUrls,
        size: github.size,
      },
      { headers: NO_CACHE_HEADERS }
    )
  }

  if (platform === 'gitee') {
    const gitee = await fetchGiteeRelease()
    if (!gitee) {
      return NextResponse.json({ error: 'Failed to fetch Gitee release' }, { status: 502 })
    }
    return NextResponse.json(
      {
        version: gitee.version,
        publishedAt: gitee.publishedAt,
        downloadUrl: gitee.downloadUrl,
        downloadUrls: gitee.downloadUrls,
        size: gitee.size,
      },
      { headers: NO_CACHE_HEADERS }
    )
  }

  // No platform param: ask CDN first, and query GitHub/Gitee only when CDN is missing or lacks that mirror link
  const cdn = await fetchCdnRelease()
  const [github, gitee] = await Promise.all([
    cdn?.fallbackUrl ? Promise.resolve(null) : fetchGithubRelease(),
    cdn?.giteeFallbackUrl ? Promise.resolve(null) : fetchGiteeRelease(),
  ])

  if (!cdn && !github && !gitee) {
    return NextResponse.json({ error: 'Failed to fetch release info' }, { status: 502 })
  }

  const githubPayload = github
    ? {
        version: github.version,
        publishedAt: github.publishedAt,
        downloadUrl: github.downloadUrl,
        downloadUrls: github.downloadUrls,
        size: github.size,
      }
    : cdn?.fallbackUrl
      ? {
          version: cdn.version,
          publishedAt: cdn.publishedAt,
          downloadUrl: cdn.fallbackUrl,
          downloadUrls: buildUniversalUrls(cdn.fallbackUrl),
          size: cdn.size,
        }
      : null

  const giteePayload = gitee
    ? {
        version: gitee.version,
        publishedAt: gitee.publishedAt,
        downloadUrl: gitee.downloadUrl,
        downloadUrls: gitee.downloadUrls,
        size: gitee.size,
      }
    : cdn?.giteeFallbackUrl
      ? {
          version: cdn.version,
          publishedAt: cdn.publishedAt,
          downloadUrl: cdn.giteeFallbackUrl,
          downloadUrls: buildUniversalUrls(cdn.giteeFallbackUrl),
          size: cdn.size,
        }
      : null

  const primary =
    cdn ??
    (gitee && (gitee.downloadUrl || gitee.downloadUrls.macos) ? gitee : null) ??
    (github && (github.downloadUrl || github.downloadUrls.macos) ? github : null) ??
    gitee ??
    github

  return NextResponse.json(
    {
      version: primary?.version ?? '',
      name: primary?.name ?? '',
      publishedAt: primary?.publishedAt ?? '',
      body: primary?.body ?? '',
      cdn: cdn
        ? {
            version: cdn.version,
            publishedAt: cdn.publishedAt,
            downloadUrl: cdn.downloadUrl,
            downloadUrls: cdn.downloadUrls,
            size: cdn.size,
            sha256: cdn.sha256,
          }
        : null,
      github: githubPayload,
      gitee: giteePayload,
    },
    { headers: NO_CACHE_HEADERS }
  )
}
