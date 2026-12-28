import { NextRequest, NextResponse } from 'next/server'
import { fetchCdnKeytaoSchemeRelease, sanitizeTrustedReleaseUrl } from '@/lib/appReleases'
import { findUniversalKeytaoAsset } from '@/lib/releaseAssets'

type ReleaseAsset = { name: string; browser_download_url: string }
type ReleaseSource = 'cdn' | 'github' | 'gitee'

async function fetchGithubAssets(): Promise<ReleaseAsset[] | null> {
  try {
    const response = await fetch(
      'https://api.github.com/repos/xkinput/KeyTao/releases/latest',
      {
        headers: {
          Accept: 'application/vnd.github.v3+json',
          'User-Agent': 'KeyTao-Next',
        },
        next: { revalidate: 600 },
      }
    )

    if (!response.ok) return null
    const data = await response.json()
    return data.assets || []
  } catch {
    return null
  }
}

async function fetchGiteeAssets(): Promise<ReleaseAsset[] | null> {
  try {
    const response = await fetch(
      'https://gitee.com/api/v5/repos/xkinput/KeyTao/releases/latest',
      {
        headers: {
          'User-Agent': 'KeyTao-Next',
        },
        next: { revalidate: 600 },
      }
    )

    if (!response.ok) return null
    const data = await response.json()
    return data.assets || []
  } catch {
    return null
  }
}

function getIosAsset(assets: ReleaseAsset[]): ReleaseAsset | undefined {
  return (
    findUniversalKeytaoAsset(assets) ??
    assets.find(asset => asset.name.toLowerCase().includes('keytao-ios-'))
  )
}

export async function GET(req: NextRequest) {
  const explicitSource = req.nextUrl.searchParams.get('source') ?? req.nextUrl.searchParams.get('platform')
  const sourceParam = explicitSource ?? 'cdn'

  if (sourceParam !== 'cdn' && sourceParam !== 'github' && sourceParam !== 'gitee') {
    return NextResponse.json(
      { error: 'Invalid source, expected cdn, github, or gitee' },
      { status: 400 }
    )
  }

  const source = sourceParam as ReleaseSource
  if (source === 'cdn') {
    const cdn = await fetchCdnKeytaoSchemeRelease()
    const safeCdnUrl = sanitizeTrustedReleaseUrl(cdn?.url)
    if (safeCdnUrl) {
      return NextResponse.redirect(safeCdnUrl, { status: 302 })
    }
    // Graceful fallback to Gitee then GitHub if CDN manifest is not yet populated
    const fallbackAssets = (await fetchGiteeAssets()) ?? (await fetchGithubAssets())
    const fallbackAsset = fallbackAssets ? getIosAsset(fallbackAssets) : undefined
    const safeFallbackUrl = sanitizeTrustedReleaseUrl(fallbackAsset?.browser_download_url)
    if (!safeFallbackUrl) {
      return NextResponse.json({ error: 'Failed to resolve latest release from CDN or upstream' }, { status: 502 })
    }
    return NextResponse.redirect(safeFallbackUrl, { status: 302 })
  }

  // Even when ?source=gitee or ?source=github is passed from legacy links, prefer CDN if no explicit source override is forced, otherwise honor requested source
  const assets = source === 'github'
    ? await fetchGithubAssets()
    : await fetchGiteeAssets()

  if (!assets) {
    return NextResponse.json(
      { error: `Failed to fetch ${source} release` },
      { status: 502 }
    )
  }

  const iosAsset = getIosAsset(assets)
  const safeAssetUrl = sanitizeTrustedReleaseUrl(iosAsset?.browser_download_url)

  if (!safeAssetUrl) {
    return NextResponse.json(
      { error: `No iOS asset found in latest ${source} release` },
      { status: 404 }
    )
  }

  return NextResponse.redirect(safeAssetUrl, { status: 302 })
}
