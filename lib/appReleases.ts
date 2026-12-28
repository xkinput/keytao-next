export type AppPlatformId = 'macos' | 'windows' | 'linux' | 'android' | 'ios'
export type AppArchId = 'arm64' | 'x64' | 'arm' | 'universal'
export type AppReleaseChannel = 'stable' | 'alpha'

export interface AppInstallerVariant {
  id: string
  platform: AppPlatformId
  arch: AppArchId
  format: 'dmg' | 'exe' | 'deb' | 'rpm' | 'apk' | 'ipa'
  label: string
  shortLabel: string
  badge: string
  recommended: boolean
  assetName: string
  size: number
  sha256: string | null
  url: string
  fallbackUrl: string
  source: 'cdn' | 'github'
}

export interface AppChannelRelease {
  tag: string
  version: string
  prerelease: boolean
  name: string
  publishedAt: string
  releaseUrl: string
  platforms: Record<AppPlatformId, AppInstallerVariant[]>
}

export interface AppReleasesSummary {
  source: 'cdn' | 'github'
  cdnBaseUrl: string
  defaultChannel: AppReleaseChannel
  stable: AppChannelRelease | null
  alpha: AppChannelRelease | null
}

export interface CdnSchemeReleaseInfo {
  version: string
  name: string
  publishedAt: string
  body: string
  url: string
  fallbackUrl: string | null
  giteeFallbackUrl: string | null
  size: number | null
  sha256: string | null
}

export const DEFAULT_PUBLIC_CDN_BASE_URL = 'https://dl.keytao.rea.ink'
const APP_GITHUB_REPO = 'xkinput/keytao-app'

export function resolvePublicCdnBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.CDN_PUBLIC_BASE_URL || env.NEXT_PUBLIC_CDN_BASE_URL || DEFAULT_PUBLIC_CDN_BASE_URL).trim()
  return raw.replace(/\/+$/, '') || DEFAULT_PUBLIC_CDN_BASE_URL
}

interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

export function parseFlutterTag(tag: string): { version: string; prerelease: boolean; semver: ParsedSemver } | null {
  if (!tag.startsWith('v')) return null
  const version = tag.slice(1)
  const match =
    /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version)
  if (!match) return null
  const prerelease = match[4] ? match[4].split('.') : []
  return {
    version,
    prerelease: prerelease.length > 0,
    semver: {
      major: Number(match[1]),
      minor: Number(match[2]),
      patch: Number(match[3]),
      prerelease,
    },
  }
}

export function shouldShowV4DirectUpgradeNote(
  summary: AppReleasesSummary | null | undefined
): boolean {
  const stableTag = summary?.stable?.tag
  if (!stableTag) return false
  const parsed = parseFlutterTag(stableTag)
  if (!parsed || parsed.prerelease) return false
  return parsed.semver.major >= 4
}

export function compareSemver(a: ParsedSemver, b: ParsedSemver): number {
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1

  const len = Math.max(a.prerelease.length, b.prerelease.length)
  for (let i = 0; i < len; i++) {
    if (i >= a.prerelease.length) return -1
    if (i >= b.prerelease.length) return 1
    const left = a.prerelease[i]
    const right = b.prerelease[i]
    if (left === right) continue
    const leftNum = /^\d+$/.test(left)
    const rightNum = /^\d+$/.test(right)
    if (leftNum && rightNum) return Number(left) - Number(right)
    if (leftNum) return -1
    if (rightNum) return 1
    return left < right ? -1 : 1
  }
  return 0
}

interface SuffixSpec {
  suffix: string
  id: string
  platform: AppPlatformId
  arch: AppArchId
  format: AppInstallerVariant['format']
  label: string
  shortLabel: string
  badge: string
  recommended: boolean
  order: number
}

const SUFFIX_SPECS: readonly SuffixSpec[] = [
  {
    suffix: '-macos-arm64.dmg',
    id: 'macos-arm64',
    platform: 'macos',
    arch: 'arm64',
    format: 'dmg',
    label: 'Apple 芯片 (M 系列)',
    shortLabel: 'Apple 芯片 (arm64)',
    badge: 'arm64 DMG',
    recommended: true,
    order: 1,
  },
  {
    suffix: '-macos-x86_64.dmg',
    id: 'macos-x86_64',
    platform: 'macos',
    arch: 'x64',
    format: 'dmg',
    label: 'Intel 芯片',
    shortLabel: 'Intel (x86_64)',
    badge: 'x86_64 DMG',
    recommended: false,
    order: 2,
  },
  {
    suffix: '-macos.dmg',
    id: 'macos-universal',
    platform: 'macos',
    arch: 'universal',
    format: 'dmg',
    label: '通用安装包 (Universal)',
    shortLabel: '通用 DMG',
    badge: 'Universal DMG',
    recommended: false,
    order: 3,
  },
  {
    suffix: '-windows-x64-setup.exe',
    id: 'windows-x64',
    platform: 'windows',
    arch: 'x64',
    format: 'exe',
    label: 'Windows 64 位安装程序',
    shortLabel: 'x64 安装包 (.exe)',
    badge: 'x64 EXE',
    recommended: true,
    order: 1,
  },
  {
    suffix: '-linux-x64.deb',
    id: 'linux-deb-x64',
    platform: 'linux',
    arch: 'x64',
    format: 'deb',
    label: 'Debian / Ubuntu (x64)',
    shortLabel: 'DEB x64',
    badge: 'x64 DEB',
    recommended: true,
    order: 1,
  },
  {
    suffix: '-linux-arm64.deb',
    id: 'linux-deb-arm64',
    platform: 'linux',
    arch: 'arm64',
    format: 'deb',
    label: 'Debian / Ubuntu (ARM64)',
    shortLabel: 'DEB ARM64',
    badge: 'ARM64 DEB',
    recommended: false,
    order: 2,
  },
  {
    suffix: '-linux-x64.rpm',
    id: 'linux-rpm-x64',
    platform: 'linux',
    arch: 'x64',
    format: 'rpm',
    label: 'Fedora / openSUSE (x64)',
    shortLabel: 'RPM x64',
    badge: 'x64 RPM',
    recommended: false,
    order: 3,
  },
  {
    suffix: '-linux-arm64.rpm',
    id: 'linux-rpm-arm64',
    platform: 'linux',
    arch: 'arm64',
    format: 'rpm',
    label: 'Fedora / openSUSE (ARM64)',
    shortLabel: 'RPM ARM64',
    badge: 'ARM64 RPM',
    recommended: false,
    order: 4,
  },
  {
    suffix: '-android-arm64-release.apk',
    id: 'android-arm64',
    platform: 'android',
    arch: 'arm64',
    format: 'apk',
    label: 'Android 主流手机 (ARM64)',
    shortLabel: 'ARM64 (推荐)',
    badge: 'ARM64 APK',
    recommended: true,
    order: 1,
  },
  {
    suffix: '-android-arm-release.apk',
    id: 'android-arm',
    platform: 'android',
    arch: 'arm',
    format: 'apk',
    label: '旧款 32 位设备 (ARMv7)',
    shortLabel: 'ARMv7',
    badge: 'ARMv7 APK',
    recommended: false,
    order: 2,
  },
  {
    suffix: '-android-x86_64-release.apk',
    id: 'android-x86_64',
    platform: 'android',
    arch: 'x64',
    format: 'apk',
    label: '平板 / 模拟器 (x86_64)',
    shortLabel: 'x86_64',
    badge: 'x86_64 APK',
    recommended: false,
    order: 3,
  },
  {
    suffix: '-ios-arm64-unsigned.ipa',
    id: 'ios-arm64',
    platform: 'ios',
    arch: 'arm64',
    format: 'ipa',
    label: 'iOS / iPadOS 未签名安装包',
    shortLabel: 'ARM64 未签名 IPA',
    badge: 'ARM64 IPA',
    recommended: true,
    order: 1,
  },
]

interface RawAssetInput {
  name: string
  size: number
  sha256: string | null
  url: string
  fallbackUrl: string
  source: 'cdn' | 'github'
}

function emptyPlatformsMap(): Record<AppPlatformId, AppInstallerVariant[]> {
  return {
    macos: [],
    windows: [],
    linux: [],
    android: [],
    ios: [],
  }
}

export function classifyAppAssets(version: string, rawAssets: readonly RawAssetInput[]): Record<AppPlatformId, AppInstallerVariant[]> {
  const prefix = `keytao-app-${version}`
  const grouped = emptyPlatformsMap()
  const orderByVariant = new Map<string, number>()

  for (const raw of rawAssets) {
    if (!raw.name.startsWith(prefix)) continue
    const suffix = raw.name.slice(prefix.length)
    const spec = SUFFIX_SPECS.find(item => item.suffix === suffix)
    if (!spec) continue
    orderByVariant.set(spec.id, spec.order)
    grouped[spec.platform].push({
      id: spec.id,
      platform: spec.platform,
      arch: spec.arch,
      format: spec.format,
      label: spec.label,
      shortLabel: spec.shortLabel,
      badge: spec.badge,
      recommended: spec.recommended,
      assetName: raw.name,
      size: raw.size,
      sha256: raw.sha256,
      url: raw.url,
      fallbackUrl: raw.fallbackUrl,
      source: raw.source,
    })
  }

  for (const platform of Object.keys(grouped) as AppPlatformId[]) {
    grouped[platform].sort(
      (a, b) => (orderByVariant.get(a.id) ?? 99) - (orderByVariant.get(b.id) ?? 99)
    )
  }
  return grouped
}

function hasAnyPlatformAsset(platforms: Record<AppPlatformId, AppInstallerVariant[]>): boolean {
  return Object.values(platforms).some(list => list.length > 0)
}

interface CandidateRelease {
  parsed: NonNullable<ReturnType<typeof parseFlutterTag>>
  release: AppChannelRelease
}

function pickSummaryFromCandidates(
  candidates: CandidateRelease[],
  source: 'cdn' | 'github',
  cdnBaseUrl: string
): AppReleasesSummary | null {
  if (candidates.length === 0) return null

  const sortedAll = [...candidates].sort((a, b) => compareSemver(b.parsed.semver, a.parsed.semver))
  const bestStable = sortedAll.find(item => !item.parsed.prerelease)?.release ?? null
  const bestOverall = sortedAll[0]
  const bestPrerelease = sortedAll.find(item => item.parsed.prerelease)?.release ?? null

  // Expose alpha whenever an alpha prerelease exists (preferring highest overall if it is a prerelease, else highest prerelease)
  const alpha = bestOverall.parsed.prerelease ? bestOverall.release : bestPrerelease
  const defaultChannel: AppReleaseChannel = bestStable ? 'stable' : 'alpha'

  return {
    source,
    cdnBaseUrl,
    defaultChannel,
    stable: bestStable,
    alpha,
  }
}

export function buildSummaryFromCdnIndex(indexJson: unknown, cdnBaseUrl: string): AppReleasesSummary | null {
  if (!indexJson || typeof indexJson !== 'object') return null
  const releases = (indexJson as { releases?: unknown }).releases
  if (!Array.isArray(releases)) return null

  const candidates: CandidateRelease[] = []
  for (const item of releases) {
    if (!item || typeof item !== 'object') continue
    const rel = item as Record<string, unknown>
    const tag = typeof rel.tag === 'string' ? rel.tag : ''
    if (typeof rel.runtime === 'string' && rel.runtime !== 'flutter') continue
    const parsed = parseFlutterTag(tag)
    if (!parsed) continue

    const rawAssets: RawAssetInput[] = Array.isArray(rel.assets)
      ? rel.assets
          .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
          .map(a => {
            const name = typeof a.name === 'string' ? a.name : ''
            const fallbackUrl =
              typeof a.fallbackUrl === 'string' && a.fallbackUrl
                ? a.fallbackUrl
                : `https://github.com/${APP_GITHUB_REPO}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`
            const url =
              typeof a.url === 'string' && a.url.startsWith('https://')
                ? a.url
                : `${cdnBaseUrl}/releases/app/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`
            const sha =
              typeof a.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(a.sha256)
                ? a.sha256.toLowerCase()
                : null
            return {
              name,
              size: typeof a.size === 'number' && a.size > 0 ? a.size : 0,
              sha256: sha,
              url,
              fallbackUrl,
              source: 'cdn' as const,
            }
          })
      : []

    const platforms = classifyAppAssets(parsed.version, rawAssets)
    if (!hasAnyPlatformAsset(platforms)) continue

    candidates.push({
      parsed,
      release: {
        tag,
        version: parsed.version,
        prerelease: parsed.prerelease,
        name: typeof rel.name === 'string' && rel.name ? rel.name : `KeyTao ${tag}`,
        publishedAt: typeof rel.publishedAt === 'string' ? rel.publishedAt : '',
        releaseUrl:
          typeof rel.releaseUrl === 'string' && rel.releaseUrl
            ? rel.releaseUrl
            : `https://github.com/${APP_GITHUB_REPO}/releases/tag/${tag}`,
        platforms,
      },
    })
  }

  return pickSummaryFromCandidates(candidates, 'cdn', cdnBaseUrl)
}

export function buildSummaryFromGithubReleases(releasesJson: unknown, cdnBaseUrl: string): AppReleasesSummary | null {
  if (!Array.isArray(releasesJson)) return null

  const candidates: CandidateRelease[] = []
  for (const item of releasesJson) {
    if (!item || typeof item !== 'object') continue
    const rel = item as Record<string, unknown>
    if (rel.draft === true) continue
    const tag = typeof rel.tag_name === 'string' ? rel.tag_name : ''
    const parsed = parseFlutterTag(tag)
    if (!parsed) continue

    const rawAssets: RawAssetInput[] = Array.isArray(rel.assets)
      ? rel.assets
          .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
          .map(a => {
            const name = typeof a.name === 'string' ? a.name : ''
            const browserUrl =
              typeof a.browser_download_url === 'string' ? a.browser_download_url : ''
            const digestRaw = typeof a.digest === 'string' ? a.digest : ''
            const shaMatch = /^sha256:([0-9a-f]{64})$/i.exec(digestRaw)
            return {
              name,
              size: typeof a.size === 'number' && a.size > 0 ? a.size : 0,
              sha256: shaMatch ? shaMatch[1].toLowerCase() : null,
              url: browserUrl,
              fallbackUrl: browserUrl,
              source: 'github' as const,
            }
          })
          .filter(a => Boolean(a.url))
      : []

    const platforms = classifyAppAssets(parsed.version, rawAssets)
    if (!hasAnyPlatformAsset(platforms)) continue

    candidates.push({
      parsed,
      release: {
        tag,
        version: parsed.version,
        prerelease: parsed.prerelease,
        name: typeof rel.name === 'string' && rel.name ? rel.name : `KeyTao ${tag}`,
        publishedAt:
          typeof rel.published_at === 'string'
            ? rel.published_at
            : typeof rel.created_at === 'string'
              ? rel.created_at
              : '',
        releaseUrl:
          typeof rel.html_url === 'string' && rel.html_url
            ? rel.html_url
            : `https://github.com/${APP_GITHUB_REPO}/releases/tag/${tag}`,
        platforms,
      },
    })
  }

  return pickSummaryFromCandidates(candidates, 'github', cdnBaseUrl)
}

const CDN_CACHE_TTL_MS = 60_000
const CDN_STALE_WAIT_MS = 500
const CDN_OUTAGE_RETRY_MS = 30_000

interface CdnCacheEntry<T> {
  value?: T
  expiresAt: number
  degraded?: boolean
  nextRetryAt?: number
  inflight?: Promise<T | null>
}

const cdnCache = new Map<string, CdnCacheEntry<unknown>>()

function startCdnRefresh<T>(
  url: string,
  entry: CdnCacheEntry<T>,
  parse: (data: unknown) => T | null,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<T | null> {
  if (entry.inflight) return entry.inflight

  const inflight = (async (): Promise<T | null> => {
    const controller = new AbortController()
    const abortTimer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetchImpl(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'KeyTao-Next' },
        cache: 'no-store',
        signal: controller.signal,
      })
      if (res.ok) {
        const parsed = parse(await res.json())
        if (parsed !== null) {
          entry.value = parsed
          entry.expiresAt = Date.now() + CDN_CACHE_TTL_MS
          entry.degraded = false
          entry.nextRetryAt = undefined
          return parsed
        }
      }
    } catch {
      // Fall through to last good CDN answer or caller fallback
    } finally {
      clearTimeout(abortTimer)
    }
    if (entry.value !== undefined) {
      entry.degraded = true
      entry.nextRetryAt = Date.now() + CDN_OUTAGE_RETRY_MS
      return entry.value
    }
    return null
  })().finally(() => {
    entry.inflight = undefined
    if (entry.value === undefined) {
      cdnCache.delete(url)
    }
  })

  entry.inflight = inflight
  return inflight
}

async function fetchCdnCached<T>(
  url: string,
  parse: (data: unknown) => T | null,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<T | null> {
  const now = Date.now()
  const existing = cdnCache.get(url) as CdnCacheEntry<T> | undefined
  if (existing && existing.value !== undefined) {
    if (now < existing.expiresAt) {
      return existing.value
    }
    if (existing.degraded) {
      if (!existing.inflight && now >= (existing.nextRetryAt ?? 0)) {
        void startCdnRefresh(url, existing, parse, fetchImpl, timeoutMs)
      }
      return existing.value
    }
    const inflight = startCdnRefresh(url, existing, parse, fetchImpl, timeoutMs)
    const waitMs = Math.min(CDN_STALE_WAIT_MS, timeoutMs)
    let timer: ReturnType<typeof setTimeout> | undefined
    const softTimeout = new Promise<T>(resolve => {
      timer = setTimeout(() => {
        existing.degraded = true
        resolve(existing.value as T)
      }, waitMs)
    })
    try {
      return await Promise.race([inflight, softTimeout])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  if (existing?.inflight) {
    return existing.inflight
  }

  const entry: CdnCacheEntry<T> = existing ?? { expiresAt: 0 }
  cdnCache.set(url, entry as CdnCacheEntry<unknown>)
  return startCdnRefresh(url, entry, parse, fetchImpl, timeoutMs)
}

function parseCdnKeytaoSchemeRelease(data: unknown): CdnSchemeReleaseInfo | null {
  if (!data || typeof data !== 'object') return null
  const keytao = (data as { schemes?: { keytao?: Record<string, unknown> } }).schemes?.keytao
  if (!keytao || typeof keytao.version !== 'string' || typeof keytao.url !== 'string') {
    return null
  }
  if (!keytao.version.trim() || !keytao.url.startsWith('https://')) {
    return null
  }
  return {
    version: keytao.version,
    name: typeof keytao.name === 'string' ? keytao.name : `KeyTao ${keytao.version}`,
    publishedAt: typeof keytao.publishedAt === 'string' ? keytao.publishedAt : '',
    body: typeof keytao.body === 'string' ? keytao.body : '',
    url: keytao.url,
    fallbackUrl: typeof keytao.fallbackUrl === 'string' ? keytao.fallbackUrl : null,
    giteeFallbackUrl:
      typeof keytao.giteeFallbackUrl === 'string' ? keytao.giteeFallbackUrl : null,
    size: typeof keytao.size === 'number' && keytao.size > 0 ? keytao.size : null,
    sha256:
      typeof keytao.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(keytao.sha256)
        ? keytao.sha256.toLowerCase()
        : null,
  }
}

export async function fetchAppReleasesSummary(
  fetchImpl: typeof fetch = fetch,
  cdnBaseUrl: string = resolvePublicCdnBaseUrl()
): Promise<AppReleasesSummary | null> {
  // 1. Primary: Cloudflare R2 Public CDN index (1-min in-process cache, coalesced)
  const cdnSummary = await fetchCdnCached(
    `${cdnBaseUrl}/releases/app/index.json`,
    data => buildSummaryFromCdnIndex(data, cdnBaseUrl),
    fetchImpl,
    4000
  )
  if (cdnSummary) return cdnSummary

  // 2. Fallback: GitHub Releases API (only when CDN has no cached answer)
  try {
    const ghRes = await fetchImpl(
      `https://api.github.com/repos/${APP_GITHUB_REPO}/releases?per_page=30`,
      {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'KeyTao-Next' },
        next: { revalidate: 300 },
        signal: AbortSignal.timeout(6000),
      }
    )
    if (ghRes.ok) {
      return buildSummaryFromGithubReleases(await ghRes.json(), cdnBaseUrl)
    }
  } catch {
    // Return null if both fail
  }

  return null
}

export async function fetchCdnKeytaoSchemeRelease(
  fetchImpl: typeof fetch = fetch,
  cdnBaseUrl: string = resolvePublicCdnBaseUrl()
): Promise<CdnSchemeReleaseInfo | null> {
  return fetchCdnCached(
    `${cdnBaseUrl}/schemes/manifest.json`,
    parseCdnKeytaoSchemeRelease,
    fetchImpl,
    3500
  )
}
