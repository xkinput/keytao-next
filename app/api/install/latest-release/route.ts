import { NextRequest, NextResponse } from 'next/server'
import { fetchCdnKeytaoSchemeRelease } from '@/lib/appReleases'
import { extractKeytaoDownloadInfo } from '@/lib/releaseAssets'

interface PlatformRelease {
  version: string
  downloadUrl: string | null
  downloadUrls: Record<string, string>
  size?: number | null
  sha256?: string | null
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
  (PlatformRelease & { name: string; publishedAt: string; body: string; fallbackUrl: string | null; giteeFallbackUrl: string | null }) | null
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

async function fetchGithubRelease(): Promise<PlatformRelease & { name: string; publishedAt: string; body: string } | null> {
  try {
    const res = await fetch(
      'https://api.github.com/repos/xkinput/KeyTao/releases/latest',
      {
        headers: { Accept: 'application/vnd.github.v3+json', 'User-Agent': 'KeyTao-Next' },
        next: { revalidate: 600 },
      }
    )
    if (!res.ok) return null
    const data = await res.json()
    const { downloadUrl, downloadUrls } = extractKeytaoDownloadInfo(data.assets ?? [])
    return {
      version: data.tag_name ?? '',
      name: data.name ?? '',
      publishedAt: data.published_at ?? '',
      body: data.body ?? '',
      downloadUrl,
      downloadUrls,
    }
  } catch {
    return null
  }
}

async function fetchGiteeRelease(): Promise<PlatformRelease | null> {
  try {
    const res = await fetch(
      'https://gitee.com/api/v5/repos/xkinput/KeyTao/releases/latest',
      {
        headers: { 'User-Agent': 'KeyTao-Next' },
        next: { revalidate: 600 },
      }
    )
    if (!res.ok) return null
    const data = await res.json()
    const { downloadUrl, downloadUrls } = extractKeytaoDownloadInfo(data.assets ?? [])
    return {
      version: data.tag_name ?? '',
      downloadUrl,
      downloadUrls,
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
    return NextResponse.json({
      version: cdn.version,
      name: cdn.name,
      publishedAt: cdn.publishedAt,
      body: cdn.body,
      downloadUrl: cdn.downloadUrl,
      downloadUrls: cdn.downloadUrls,
      size: cdn.size,
      sha256: cdn.sha256,
    })
  }

  if (platform === 'github') {
    const github = await fetchGithubRelease()
    if (!github) {
      return NextResponse.json({ error: 'Failed to fetch GitHub release' }, { status: 502 })
    }
    return NextResponse.json({
      version: github.version,
      name: github.name,
      publishedAt: github.publishedAt,
      body: github.body,
      downloadUrl: github.downloadUrl,
      downloadUrls: github.downloadUrls,
    })
  }

  if (platform === 'gitee') {
    const gitee = await fetchGiteeRelease()
    if (!gitee) {
      return NextResponse.json({ error: 'Failed to fetch Gitee release' }, { status: 502 })
    }
    return NextResponse.json({
      version: gitee.version,
      downloadUrl: gitee.downloadUrl,
      downloadUrls: gitee.downloadUrls,
    })
  }

  // No platform param: fetch CDN, GitHub, and Gitee in parallel
  const [cdn, github, gitee] = await Promise.all([
    fetchCdnRelease(),
    fetchGithubRelease(),
    fetchGiteeRelease(),
  ])

  if (!cdn && !github && !gitee) {
    return NextResponse.json({ error: 'Failed to fetch release info' }, { status: 502 })
  }

  const githubPayload = github
    ? { version: github.version, downloadUrl: github.downloadUrl, downloadUrls: github.downloadUrls }
    : cdn?.fallbackUrl
      ? { version: cdn.version, downloadUrl: cdn.fallbackUrl, downloadUrls: buildUniversalUrls(cdn.fallbackUrl) }
      : null

  const giteePayload = gitee
    ? { version: gitee.version, downloadUrl: gitee.downloadUrl, downloadUrls: gitee.downloadUrls }
    : cdn?.giteeFallbackUrl
      ? { version: cdn.version, downloadUrl: cdn.giteeFallbackUrl, downloadUrls: buildUniversalUrls(cdn.giteeFallbackUrl) }
      : null

  return NextResponse.json({
    version: cdn?.version ?? gitee?.version ?? github?.version ?? '',
    name: cdn?.name || github?.name || '',
    publishedAt: cdn?.publishedAt || github?.publishedAt || '',
    body: cdn?.body || github?.body || '',
    cdn: cdn
      ? {
          version: cdn.version,
          downloadUrl: cdn.downloadUrl,
          downloadUrls: cdn.downloadUrls,
          size: cdn.size,
          sha256: cdn.sha256,
        }
      : null,
    github: githubPayload,
    gitee: giteePayload,
  })
}
