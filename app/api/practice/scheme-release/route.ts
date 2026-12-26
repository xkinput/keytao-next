import { NextRequest, NextResponse } from 'next/server'
import { resolvePublicCdnBaseUrl } from '@/lib/appReleases'
import { findUniversalKeytaoAsset } from '@/lib/releaseAssets'

type PracticeSchemeKey = 'keytao' | 'xmjd' | 'xmjd-feiding' | 'txjx' | 'keydo'

interface ReleaseAssetSchemeSource {
  type: 'release-asset'
  owner: string
  repo: string
  assetName?: string
  label: string
  releaseChannel?: 'latest' | 'prerelease'
  giteeRepo?: { owner: string; repo: string }
}

type PracticeSchemeSource = ReleaseAssetSchemeSource

const FETCH_TIMEOUT_MS = 12_000
const FETCH_ATTEMPTS = 2

const PRACTICE_SCHEME_SOURCES: Record<PracticeSchemeKey, PracticeSchemeSource> = {
  keytao: {
    type: 'release-asset',
    owner: 'xkinput',
    repo: 'KeyTao',
    assetName: 'keytao-linux',
    label: '键道6',
    giteeRepo: { owner: 'xkinput', repo: 'KeyTao' },
  },
  xmjd: {
    type: 'release-asset',
    owner: 'hugh7007',
    repo: 'xmjd6-rere',
    assetName: 'xmjd6.zip',
    label: '星猫键道',
  },
  // Same release's non-top-up package: differs from xmjd only by translator/enable_sentence
  'xmjd-feiding': {
    type: 'release-asset',
    owner: 'hugh7007',
    repo: 'xmjd6-rere',
    assetName: 'feiding-xmjd6.zip',
    label: '星猫键道（非顶）',
  },
  txjx: {
    type: 'release-asset',
    owner: 'wzxmer',
    repo: 'rime-txjx',
    assetName: 'txjx.zip',
    label: '天行键',
  },
  keydo: {
    type: 'release-asset',
    owner: 'pingshunhuangalex',
    repo: 'rime-keydo',
    releaseChannel: 'prerelease',
    label: '键道·我流',
  },
}

function isPracticeSchemeKey(value: string | null): value is PracticeSchemeKey {
  return (
    value === 'keytao' ||
    value === 'xmjd' ||
    value === 'xmjd-feiding' ||
    value === 'txjx' ||
    value === 'keydo'
  )
}

function findAsset(
  scheme: PracticeSchemeKey,
  assets: { name: string; browser_download_url: string }[],
  source: ReleaseAssetSchemeSource
) {
  if (scheme === 'keytao') {
    const universal = findUniversalKeytaoAsset(assets)
    if (universal) return universal
  }

  if (!source.assetName) {
    return assets.find((asset) => asset.name.toLowerCase().endsWith('.zip'))
  }

  const expectedName = source.assetName.toLowerCase()
  return assets.find((asset) => {
    const name = asset.name.toLowerCase()
    return expectedName.endsWith('.zip') ? name === expectedName : name.includes(expectedName) && name.endsWith('.zip')
  })
}

async function fetchJsonWithRetry(url: string, headers: Record<string, string>) {
  for (let attempt = 0; attempt < FETCH_ATTEMPTS; attempt++) {
    try {
      const response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        next: { revalidate: 600 },
      })
      if (response.ok) {
        return await response.json()
      }
    } catch {
      // Retry on transient timeout / network error
    }
  }
  return null
}

async function fetchGithubJson(url: string) {
  return await fetchJsonWithRetry(url, {
    Accept: 'application/vnd.github.v3+json',
    'User-Agent': 'KeyTao-Next',
  })
}

async function fetchGiteeJson(url: string) {
  return await fetchJsonWithRetry(url, {
    'User-Agent': 'KeyTao-Next',
  })
}

async function fetchCdnPracticeScheme(
  scheme: PracticeSchemeKey,
  source: ReleaseAssetSchemeSource
) {
  const cdnBase = resolvePublicCdnBaseUrl()
  try {
    const res = await fetch(`${cdnBase}/schemes/manifest.json`, {
      headers: { Accept: 'application/json', 'User-Agent': 'KeyTao-Next' },
      signal: AbortSignal.timeout(3500),
      next: { revalidate: 300 },
    })
    if (!res.ok) return null
    const manifest = (await res.json()) as {
      schemes?: Record<string, Record<string, unknown>>
    }
    const entry = manifest?.schemes?.[scheme]
    if (!entry || typeof entry.version !== 'string' || typeof entry.url !== 'string') {
      return null
    }
    if (!entry.version.trim() || !entry.url.startsWith('https://')) {
      return null
    }
    const fallbackUrl =
      (typeof entry.giteeFallbackUrl === 'string' && entry.giteeFallbackUrl) ||
      (typeof entry.fallbackUrl === 'string' && entry.fallbackUrl) ||
      entry.url
    const assetName =
      (typeof entry.assetName === 'string' && entry.assetName) ||
      entry.url.split('/').pop() ||
      `${scheme}.zip`
    return NextResponse.json({
      scheme,
      sourceType: 'cdn',
      label: source.label,
      version: entry.version,
      name: typeof entry.name === 'string' && entry.name ? entry.name : entry.version,
      publishedAt: typeof entry.publishedAt === 'string' ? entry.publishedAt : '',
      cdnUrl: entry.url,
      downloadUrl: fallbackUrl,
      assetName,
    })
  } catch {
    return null
  }
}

async function getReleaseAsset(scheme: PracticeSchemeKey, source: ReleaseAssetSchemeSource) {
  // 1. Prefer Cloudflare R2 public CDN manifest first (zero ECS proxy load, global edge cache)
  const cdnResponse = await fetchCdnPracticeScheme(scheme, source)
  if (cdnResponse) return cdnResponse

  // 2. Fall back to Gitee mirror when available, then GitHub.
  if (source.giteeRepo && source.releaseChannel !== 'prerelease') {
    const giteeRelease = await fetchGiteeJson(
      `https://gitee.com/api/v5/repos/${source.giteeRepo.owner}/${source.giteeRepo.repo}/releases/latest`
    )
    if (giteeRelease) {
      const giteeAsset = findAsset(scheme, giteeRelease.assets ?? [], source)
      if (giteeAsset) {
        return NextResponse.json({
          scheme,
          sourceType: source.type,
          label: source.label,
          version: giteeRelease.tag_name ?? '',
          name: giteeRelease.name ?? '',
          publishedAt: giteeRelease.created_at ?? '',
          downloadUrl: giteeAsset.browser_download_url,
          assetName: giteeAsset.name,
        })
      }
    }
  }

  const release = source.releaseChannel === 'prerelease'
    ? await (async () => {
      const releases = await fetchGithubJson(`https://api.github.com/repos/${source.owner}/${source.repo}/releases`)
      return Array.isArray(releases) ? releases.find((item) => item?.prerelease && !item?.draft) ?? null : null
    })()
    : await fetchGithubJson(`https://api.github.com/repos/${source.owner}/${source.repo}/releases/latest`)
  if (!release) {
    return NextResponse.json({ error: `Failed to fetch ${source.label} release` }, { status: 502 })
  }

  const asset = findAsset(scheme, release.assets ?? [], source)
  if (!asset) {
    return NextResponse.json({ error: `${source.label} release does not contain a usable zip asset` }, { status: 404 })
  }

  return NextResponse.json({
    scheme,
    sourceType: source.type,
    label: source.label,
    version: release.tag_name ?? '',
    name: release.name ?? '',
    publishedAt: release.published_at ?? '',
    downloadUrl: asset.browser_download_url,
    assetName: asset.name,
  })
}

export async function GET(request: NextRequest) {
  const scheme = request.nextUrl.searchParams.get('scheme')
  if (!isPracticeSchemeKey(scheme)) {
    return NextResponse.json({ error: 'Invalid scheme' }, { status: 400 })
  }

  const source = PRACTICE_SCHEME_SOURCES[scheme]
  return await getReleaseAsset(scheme, source)
}
