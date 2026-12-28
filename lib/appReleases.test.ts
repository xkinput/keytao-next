import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildSummaryFromCdnIndex,
  buildSummaryFromGithubReleases,
  classifyAppAssets,
  fetchAppReleasesSummary,
  fetchCdnKeytaoSchemeRelease,
  sanitizeTrustedReleaseUrl,
  shouldShowV4DirectUpgradeNote,
  shouldShowV4PreviewNotice,
} from './appReleases'

function makeCdnAppIndex(stableVersion: string, alphaVersion: string) {
  return {
    schemaVersion: 1,
    releases: [
      {
        tag: `v${alphaVersion}`,
        runtime: 'flutter',
        prerelease: true,
        publishedAt: '2026-12-28T08:00:00Z',
        assets: [
          {
            name: `keytao-app-${alphaVersion}-macos-arm64.dmg`,
            size: 51_000_000,
            sha256: 'a'.repeat(64),
            url: `https://dl.keytao.rea.ink/releases/app/v${alphaVersion}/keytao-app-${alphaVersion}-macos-arm64.dmg`,
          },
        ],
      },
      {
        tag: `v${stableVersion}`,
        runtime: 'flutter',
        prerelease: false,
        publishedAt: '2026-12-27T08:00:00Z',
        assets: [
          {
            name: `keytao-app-${stableVersion}-macos-arm64.dmg`,
            size: 49_000_000,
            sha256: 'b'.repeat(64),
            url: `https://dl.keytao.rea.ink/releases/app/v${stableVersion}/keytao-app-${stableVersion}-macos-arm64.dmg`,
          },
        ],
      },
    ],
  }
}

function makeCdnSchemeManifest(version: string) {
  return {
    schemaVersion: 1,
    schemes: {
      keytao: {
        version,
        name: `KeyTao ${version}`,
        publishedAt: '2026-12-28T08:00:00Z',
        body: 'Changelog',
        url: `https://dl.keytao.rea.ink/schemes/packages/schemes/keytao/${version}/keytao-${version}.zip`,
        fallbackUrl: `https://github.com/xkinput/KeyTao/releases/download/${version}/keytao-${version}.zip`,
        giteeFallbackUrl: `https://gitee.com/xkinput/KeyTao/releases/download/${version}/keytao-${version}.zip`,
        size: 1_600_000,
        sha256: 'e'.repeat(64),
      },
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('appReleases CDN & GitHub fallback resolution', () => {
  it('classifies all cross-platform installer assets in deterministic architecture order', () => {
    const assets = [
      'keytao-app-2.4.0-macos.dmg',
      'keytao-app-2.4.0-macos-x86_64.dmg',
      'keytao-app-2.4.0-macos-arm64.dmg',
      'keytao-app-2.4.0-windows-x64-setup.exe',
      'keytao-app-2.4.0-linux-arm64.rpm',
      'keytao-app-2.4.0-linux-x64.deb',
      'keytao-app-2.4.0-android-x86_64-release.apk',
      'keytao-app-2.4.0-android-arm64-release.apk',
      'keytao-app-2.4.0-ios-arm64-unsigned.ipa',
    ].map(name => ({
      name,
      size: 1024,
      sha256: 'a'.repeat(64),
      url: `https://dl.keytao.rea.ink/releases/app/v2.4.0/${name}`,
      fallbackUrl: `https://github.com/xkinput/keytao-app/releases/download/v2.4.0/${name}`,
      source: 'cdn' as const,
    }))

    const platforms = classifyAppAssets('2.4.0', assets)
    expect(platforms.macos.map(item => item.id)).toEqual([
      'macos-arm64',
      'macos-x86_64',
      'macos-universal',
    ])
    expect(platforms.linux.map(item => item.id)).toEqual(['linux-deb-x64', 'linux-rpm-arm64'])
    expect(platforms.android.map(item => item.id)).toEqual(['android-arm64', 'android-x86_64'])
    expect(platforms.windows[0].id).toBe('windows-x64')
    expect(platforms.ios[0].id).toBe('ios-arm64')
  })

  it('defaults to stable channel when both stable and newer alpha exist on CDN, and ignores exact-v* tags', () => {
    const summary = buildSummaryFromCdnIndex(
      {
        schemaVersion: 1,
        releases: [
          {
            tag: 'exact-v6.0.0-alpha.9',
            runtime: 'exact',
            prerelease: true,
            assets: [
              {
                name: 'keytao-exact-6.0.0-alpha.9-windows-x64-setup.exe',
                size: 100,
                sha256: 'a'.repeat(64),
                url: 'https://dl.keytao.rea.ink/releases/app/exact-v6.0.0-alpha.9/keytao-exact-6.0.0-alpha.9-windows-x64-setup.exe',
              },
            ],
          },
          {
            tag: 'v2.5.0-alpha.3',
            runtime: 'flutter',
            prerelease: true,
            publishedAt: '2026-12-26T10:00:00Z',
            assets: [
              {
                name: 'keytao-app-2.5.0-alpha.3-macos-arm64.dmg',
                size: 50_000_000,
                sha256: 'b'.repeat(64),
                url: 'https://dl.keytao.rea.ink/releases/app/v2.5.0-alpha.3/keytao-app-2.5.0-alpha.3-macos-arm64.dmg',
              },
            ],
          },
          {
            tag: 'v2.4.2',
            runtime: 'flutter',
            prerelease: false,
            publishedAt: '2026-12-20T10:00:00Z',
            assets: [
              {
                name: 'keytao-app-2.4.2-macos-arm64.dmg',
                size: 48_000_000,
                sha256: 'c'.repeat(64),
                url: 'https://dl.keytao.rea.ink/releases/app/v2.4.2/keytao-app-2.4.2-macos-arm64.dmg',
              },
            ],
          },
        ],
      },
      'https://dl.keytao.rea.ink'
    )

    expect(summary).not.toBeNull()
    expect(summary!.source).toBe('cdn')
    expect(summary!.defaultChannel).toBe('stable')
    expect(summary!.stable?.version).toBe('2.4.2')
    expect(summary!.alpha?.version).toBe('2.5.0-alpha.3')
    expect(summary!.stable?.platforms.macos[0].url).toBe(
      'https://dl.keytao.rea.ink/releases/app/v2.4.2/keytao-app-2.4.2-macos-arm64.dmg'
    )
  })

  it('falls back to GitHub Releases API automatically when CDN index is unavailable', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('dl.keytao.rea.ink')) {
        return new Response('Not Found', { status: 404 })
      }
      return new Response(
        JSON.stringify([
          {
            tag_name: 'v3.0.4-alpha.14',
            name: 'KeyTao (Flutter) v3.0.4-alpha.14',
            draft: false,
            prerelease: true,
            published_at: '2026-12-25T12:00:00Z',
            html_url: 'https://github.com/xkinput/keytao-app/releases/tag/v3.0.4-alpha.14',
            assets: [
              {
                name: 'keytao-app-3.0.4-alpha.14-windows-x64-setup.exe',
                size: 42_000_000,
                digest: `sha256:${'d'.repeat(64)}`,
                browser_download_url:
                  'https://github.com/xkinput/keytao-app/releases/download/v3.0.4-alpha.14/keytao-app-3.0.4-alpha.14-windows-x64-setup.exe',
              },
            ],
          },
        ]),
        { status: 200 }
      )
    }) as unknown as typeof fetch

    const summary = await fetchAppReleasesSummary(fetchMock, 'https://dl.keytao.rea.ink')
    expect(summary).not.toBeNull()
    expect(summary!.source).toBe('github')
    expect(summary!.defaultChannel).toBe('alpha')
    expect(summary!.stable).toBeNull()
    expect(summary!.alpha?.version).toBe('3.0.4-alpha.14')
    expect(summary!.alpha?.platforms.windows[0].sha256).toBe('d'.repeat(64))
    expect(buildSummaryFromGithubReleases([], 'https://dl.keytao.rea.ink')).toBeNull()
  })

  it('parses KeyTao Rime scheme release metadata from CDN schemes/manifest.json', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          schemaVersion: 1,
          schemes: {
            keytao: {
              version: 'v1.4.2',
              name: 'KeyTao v1.4.2',
              publishedAt: '2026-12-20T08:00:00Z',
              body: 'Changelog',
              url: 'https://dl.keytao.rea.ink/schemes/packages/schemes/keytao/v1.4.2/keytao-v1.4.2.zip',
              fallbackUrl:
                'https://github.com/xkinput/KeyTao/releases/download/v1.4.2/keytao-v1.4.2.zip',
              giteeFallbackUrl:
                'https://gitee.com/xkinput/KeyTao/releases/download/v1.4.2/keytao-v1.4.2.zip',
              size: 123456,
              sha256: 'e'.repeat(64),
            },
          },
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch

    const scheme = await fetchCdnKeytaoSchemeRelease(fetchMock, 'https://dl.keytao.rea.ink')
    expect(scheme?.version).toBe('v1.4.2')
    expect(scheme?.url).toBe(
      'https://dl.keytao.rea.ink/schemes/packages/schemes/keytao/v1.4.2/keytao-v1.4.2.zip'
    )
    expect(scheme?.size).toBe(123456)
  })

  it('shows a new stable and new alpha on the first call after one minute without query params or Next revalidate', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-28T10:00:00Z'))
    const cdnBase = 'https://cdn-app-fresh.test'
    let current = makeCdnAppIndex('3.0.4', '4.0.0-alpha.1')

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(`${cdnBase}/releases/app/index.json`)
      expect(init?.cache).toBe('no-store')
      expect((init as { next?: unknown } | undefined)?.next).toBeUndefined()
      return new Response(JSON.stringify(current), { status: 200 })
    }) as unknown as typeof fetch

    const initial = await fetchAppReleasesSummary(fetchMock, cdnBase)
    expect(initial?.stable?.version).toBe('3.0.4')
    expect(initial?.alpha?.version).toBe('4.0.0-alpha.1')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    current = makeCdnAppIndex('3.0.5', '4.0.0-alpha.2')

    // Within one minute, stays on the in-process cached copy
    vi.advanceTimersByTime(59_000)
    const cached = await fetchAppReleasesSummary(fetchMock, cdnBase)
    expect(cached?.stable?.version).toBe('3.0.4')
    expect(cached?.alpha?.version).toBe('4.0.0-alpha.1')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // After one minute, the very first caller waits for and receives the new release
    vi.advanceTimersByTime(1_000)
    const refreshed = await fetchAppReleasesSummary(fetchMock, cdnBase)
    expect(refreshed?.stable?.version).toBe('3.0.5')
    expect(refreshed?.alpha?.version).toBe('4.0.0-alpha.2')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('shows a new Rime package on the first call after one minute without query params or Next revalidate', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-28T10:00:00Z'))
    const cdnBase = 'https://cdn-scheme-fresh.test'
    let current = makeCdnSchemeManifest('v1.4.8')

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(`${cdnBase}/schemes/manifest.json`)
      expect(init?.cache).toBe('no-store')
      expect((init as { next?: unknown } | undefined)?.next).toBeUndefined()
      return new Response(JSON.stringify(current), { status: 200 })
    }) as unknown as typeof fetch

    const initial = await fetchCdnKeytaoSchemeRelease(fetchMock, cdnBase)
    expect(initial?.version).toBe('v1.4.8')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    current = makeCdnSchemeManifest('v1.4.9')

    vi.advanceTimersByTime(59_000)
    const cached = await fetchCdnKeytaoSchemeRelease(fetchMock, cdnBase)
    expect(cached?.version).toBe('v1.4.8')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1_000)
    const refreshed = await fetchCdnKeytaoSchemeRelease(fetchMock, cdnBase)
    expect(refreshed?.version).toBe('v1.4.9')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('coalesces 20 concurrent calls into a single CDN request per file', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-28T10:00:00Z'))
    const cdnBase = 'https://cdn-coalesce.test'

    let resolveApp!: () => void
    let resolveScheme!: () => void
    const appGate = new Promise<void>(resolve => { resolveApp = resolve })
    const schemeGate = new Promise<void>(resolve => { resolveScheme = resolve })

    const appFetchMock = vi.fn(async () => {
      await appGate
      return new Response(JSON.stringify(makeCdnAppIndex('3.1.0', '4.0.0-alpha.3')), { status: 200 })
    }) as unknown as typeof fetch

    const schemeFetchMock = vi.fn(async () => {
      await schemeGate
      return new Response(JSON.stringify(makeCdnSchemeManifest('v1.5.0')), { status: 200 })
    }) as unknown as typeof fetch

    const appPromises = Array.from({ length: 20 }, () => fetchAppReleasesSummary(appFetchMock, cdnBase))
    const schemePromises = Array.from({ length: 20 }, () => fetchCdnKeytaoSchemeRelease(schemeFetchMock, cdnBase))

    resolveApp()
    resolveScheme()

    const [appResults, schemeResults] = await Promise.all([
      Promise.all(appPromises),
      Promise.all(schemePromises),
    ])

    expect(appFetchMock).toHaveBeenCalledTimes(1)
    expect(schemeFetchMock).toHaveBeenCalledTimes(1)
    expect(appResults.every(item => item?.stable?.version === '3.1.0')).toBe(true)
    expect(schemeResults.every(item => item?.version === 'v1.5.0')).toBe(true)
  })

  it('returns the last good CDN answer before falling back when a later CDN fetch fails', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-28T10:00:00Z'))
    const cdnBase = 'https://cdn-stale-fallback.test'

    let failCdn = false
    const appFetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith(cdnBase)) {
        if (failCdn) return new Response('Service Unavailable', { status: 503 })
        return new Response(JSON.stringify(makeCdnAppIndex('3.0.4', '4.0.0-alpha.1')), { status: 200 })
      }
      throw new Error(`Unexpected fallback fetch to ${url}`)
    }) as unknown as typeof fetch

    const schemeFetchMock = vi.fn(async () => {
      if (failCdn) throw new Error('CDN network timeout')
      return new Response(JSON.stringify(makeCdnSchemeManifest('v1.4.8')), { status: 200 })
    }) as unknown as typeof fetch

    const firstApp = await fetchAppReleasesSummary(appFetchMock, cdnBase)
    const firstScheme = await fetchCdnKeytaoSchemeRelease(schemeFetchMock, cdnBase)
    expect(firstApp?.source).toBe('cdn')
    expect(firstApp?.stable?.version).toBe('3.0.4')
    expect(firstScheme?.version).toBe('v1.4.8')

    failCdn = true
    vi.advanceTimersByTime(60_000)

    const fallbackApp = await fetchAppReleasesSummary(appFetchMock, cdnBase)
    const fallbackScheme = await fetchCdnKeytaoSchemeRelease(schemeFetchMock, cdnBase)
    expect(fallbackApp?.source).toBe('cdn')
    expect(fallbackApp?.stable?.version).toBe('3.0.4')
    expect(fallbackApp?.alpha?.version).toBe('4.0.0-alpha.1')
    expect(fallbackScheme?.version).toBe('v1.4.8')
    expect(appFetchMock).toHaveBeenCalledTimes(2)
    expect(schemeFetchMock).toHaveBeenCalledTimes(2)
  })

  it('returns the cached CDN answer at once during a CDN outage and refreshes in the background', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-28T10:00:00Z'))
    const cdnBase = 'https://cdn-outage-swr.test'

    let mode: 'healthy-old' | 'outage-hang' | 'healthy-new' = 'healthy-old'

    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (mode === 'healthy-old') {
        return new Response(JSON.stringify(makeCdnAppIndex('3.0.4', '4.0.0-alpha.1')), { status: 200 })
      }
      if (mode === 'healthy-new') {
        return new Response(JSON.stringify(makeCdnAppIndex('4.0.0', '4.0.1-alpha.1')), { status: 200 })
      }
      // Simulate a blackholed CDN that hangs until aborted (4s timeout)
      return await new Promise<Response>((_, reject) => {
        const onAbort = () => reject(new Error('The operation was aborted'))
        if (init?.signal?.aborted) {
          onAbort()
          return
        }
        init?.signal?.addEventListener('abort', onAbort, { once: true })
      })
    }) as unknown as typeof fetch

    const initial = await fetchAppReleasesSummary(fetchMock, cdnBase)
    expect(initial?.stable?.version).toBe('3.0.4')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // CDN goes into a hanging outage after cache expires
    mode = 'outage-hang'
    vi.advanceTimersByTime(60_000)

    let firstSettled = false
    const firstDuringOutage = fetchAppReleasesSummary(fetchMock, cdnBase).then(res => {
      firstSettled = true
      return res
    })

    // Must settle well before the 4s CDN timeout (e.g. within 600ms)
    await vi.advanceTimersByTimeAsync(600)
    expect(firstSettled).toBe(true)
    expect((await firstDuringOutage)?.stable?.version).toBe('3.0.4')
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // Subsequent calls while degraded must return at once (0ms) without waiting 4s
    const secondDuringOutage = await fetchAppReleasesSummary(fetchMock, cdnBase)
    expect(secondDuringOutage?.stable?.version).toBe('3.0.4')

    // Let the hung request time out after 4s
    await vi.advanceTimersByTimeAsync(4_000)
    const thirdDuringOutage = await fetchAppReleasesSummary(fetchMock, cdnBase)
    expect(thirdDuringOutage?.stable?.version).toBe('3.0.4')

    // CDN recovers: once the outage retry cooldown elapses, a call returns cached immediately
    // and refreshes behind it so the next call sees 4.0.0
    mode = 'healthy-new'
    await vi.advanceTimersByTimeAsync(60_000)
    const triggerRecovery = await fetchAppReleasesSummary(fetchMock, cdnBase)
    expect(triggerRecovery?.stable?.version).toBe('3.0.4')
    await vi.advanceTimersByTimeAsync(0)

    const afterRecovery = await fetchAppReleasesSummary(fetchMock, cdnBase)
    expect(afterRecovery?.stable?.version).toBe('4.0.0')
  })

  it('shows the 4.0 direct-upgrade note only when the newest stable release is 4.0 or later', () => {
    expect(shouldShowV4DirectUpgradeNote(null)).toBe(false)
    expect(shouldShowV4DirectUpgradeNote(undefined)).toBe(false)

    const onlyAlpha4 = buildSummaryFromCdnIndex(
      {
        schemaVersion: 1,
        releases: [
          {
            tag: 'v4.0.0-alpha.5',
            runtime: 'flutter',
            prerelease: true,
            publishedAt: '2026-12-28T08:00:00Z',
            assets: [
              {
                name: 'keytao-app-4.0.0-alpha.5-macos-arm64.dmg',
                size: 51_000_000,
                sha256: 'a'.repeat(64),
                url: 'https://dl.keytao.rea.ink/releases/app/v4.0.0-alpha.5/keytao-app-4.0.0-alpha.5-macos-arm64.dmg',
              },
            ],
          },
        ],
      },
      'https://dl.keytao.rea.ink'
    )
    expect(shouldShowV4DirectUpgradeNote(onlyAlpha4)).toBe(false)

    const stable3WithAlpha4 = buildSummaryFromCdnIndex(
      makeCdnAppIndex('3.0.4', '4.0.0-alpha.5'),
      'https://dl.keytao.rea.ink'
    )
    expect(shouldShowV4DirectUpgradeNote(stable3WithAlpha4)).toBe(false)

    const stable400 = buildSummaryFromCdnIndex(
      makeCdnAppIndex('4.0.0', '4.0.1-alpha.1'),
      'https://dl.keytao.rea.ink'
    )
    expect(shouldShowV4DirectUpgradeNote(stable400)).toBe(true)

    const stable412 = buildSummaryFromCdnIndex(
      makeCdnAppIndex('4.1.2', '4.2.0-alpha.1'),
      'https://dl.keytao.rea.ink'
    )
    expect(shouldShowV4DirectUpgradeNote(stable412)).toBe(true)

    expect(shouldShowV4PreviewNotice(null)).toBe(true)
    expect(shouldShowV4PreviewNotice(onlyAlpha4)).toBe(true)
    expect(shouldShowV4PreviewNotice(stable3WithAlpha4)).toBe(true)
    expect(shouldShowV4PreviewNotice(stable400)).toBe(false)
    expect(shouldShowV4PreviewNotice(stable412)).toBe(false)
  })

  it('F1: accepts only https URLs on trusted release hosts and treats untrusted URLs as missing', async () => {
    expect(sanitizeTrustedReleaseUrl('https://dl.keytao.rea.ink/a.dmg')).toBe('https://dl.keytao.rea.ink/a.dmg')
    expect(sanitizeTrustedReleaseUrl('https://github.com/xkinput/keytao-app/releases/tag/v3.0.4')).toBe(
      'https://github.com/xkinput/keytao-app/releases/tag/v3.0.4'
    )
    expect(sanitizeTrustedReleaseUrl('https://gitee.com/xkinput/KeyTao/releases/download/v1.4.9/keytao-v1.4.9.zip')).toBe(
      'https://gitee.com/xkinput/KeyTao/releases/download/v1.4.9/keytao-v1.4.9.zip'
    )
    expect(sanitizeTrustedReleaseUrl('https://evil.example/keytao.dmg')).toBeNull()
    expect(sanitizeTrustedReleaseUrl('http://dl.keytao.rea.ink/keytao.dmg')).toBeNull()
    expect(sanitizeTrustedReleaseUrl('javascript:alert(1)')).toBeNull()

    const appSummary = buildSummaryFromCdnIndex(
      {
        schemaVersion: 1,
        releases: [
          {
            tag: 'v3.0.4',
            runtime: 'flutter',
            prerelease: false,
            releaseUrl: 'javascript:alert(1)',
            publishedAt: '2026-12-27T08:00:00Z',
            assets: [
              {
                name: 'keytao-app-3.0.4-macos-arm64.dmg',
                size: 49_000_000,
                sha256: 'a'.repeat(64),
                url: 'https://evil.example/keytao.dmg',
                fallbackUrl: 'javascript:alert(2)',
              },
              {
                name: 'keytao-app-3.0.4-windows-x64-setup.exe',
                size: 42_000_000,
                sha256: 'b'.repeat(64),
                url: 'https://dl.keytao.rea.ink/releases/app/v3.0.4/keytao-app-3.0.4-windows-x64-setup.exe',
                fallbackUrl: 'javascript:alert(2)',
              },
            ],
          },
        ],
      },
      'https://dl.keytao.rea.ink'
    )

    expect(appSummary).not.toBeNull()
    expect(appSummary!.stable?.releaseUrl).toBe('')
    expect(appSummary!.stable?.platforms.macos).toHaveLength(0)
    expect(appSummary!.stable?.platforms.windows).toHaveLength(1)
    expect(appSummary!.stable?.platforms.windows[0].fallbackUrl).toBe('')

    const badSchemeFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          schemaVersion: 1,
          schemes: {
            keytao: {
              version: 'v1.4.9',
              url: 'https://evil.example/keytao.zip',
              fallbackUrl: 'javascript:alert(3)',
              giteeFallbackUrl: 'http://evil.example/g.zip',
            },
          },
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch
    expect(await fetchCdnKeytaoSchemeRelease(badSchemeFetch, 'https://cdn-f1-bad.test')).toBeNull()

    const partialSchemeFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          schemaVersion: 1,
          schemes: {
            keytao: {
              version: 'v1.4.9',
              url: 'https://dl.keytao.rea.ink/schemes/packages/schemes/keytao/v1.4.9/keytao-v1.4.9.zip',
              fallbackUrl: 'javascript:alert(3)',
              giteeFallbackUrl: 'http://evil.example/g.zip',
            },
          },
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch
    const partialScheme = await fetchCdnKeytaoSchemeRelease(partialSchemeFetch, 'https://cdn-f1-partial.test')
    expect(partialScheme?.url).toBe(
      'https://dl.keytao.rea.ink/schemes/packages/schemes/keytao/v1.4.9/keytao-v1.4.9.zip'
    )
    expect(partialScheme?.fallbackUrl).toBeNull()
    expect(partialScheme?.giteeFallbackUrl).toBeNull()
  })

  it('F3: waits ~30s before retrying CDN after cold failure and coalesces concurrent GitHub fallback calls', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-28T10:00:00Z'))
    const cdnBase = 'https://cdn-cold-outage-f3.test'

    let cdnHealthy = false
    let cdnCalls = 0
    let ghCalls = 0
    let releaseGh!: () => void
    const ghGate = new Promise<void>(resolve => { releaseGh = resolve })

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith(cdnBase)) {
        cdnCalls++
        if (!cdnHealthy) return new Response('Service Unavailable', { status: 503 })
        return new Response(JSON.stringify(makeCdnAppIndex('3.0.4', '4.0.0-alpha.1')), { status: 200 })
      }
      if (url.includes('api.github.com')) {
        ghCalls++
        await ghGate
        return new Response(
          JSON.stringify([
            {
              tag_name: 'v3.0.4',
              name: 'KeyTao v3.0.4',
              draft: false,
              prerelease: false,
              published_at: '2026-12-27T08:00:00Z',
              html_url: 'https://github.com/xkinput/keytao-app/releases/tag/v3.0.4',
              assets: [
                {
                  name: 'keytao-app-3.0.4-macos-arm64.dmg',
                  size: 49_000_000,
                  browser_download_url:
                    'https://github.com/xkinput/keytao-app/releases/download/v3.0.4/keytao-app-3.0.4-macos-arm64.dmg',
                },
              ],
            },
          ]),
          { status: 200 }
        )
      }
      throw new Error(`Unexpected URL ${url}`)
    }) as unknown as typeof fetch

    const concurrent = Array.from({ length: 10 }, () => fetchAppReleasesSummary(fetchMock, cdnBase))
    await vi.advanceTimersByTimeAsync(0)
    releaseGh()
    const results = await Promise.all(concurrent)

    expect(cdnCalls).toBe(1)
    expect(ghCalls).toBe(1)
    expect(results.every(r => r?.source === 'github' && r.stable?.version === '3.0.4')).toBe(true)

    // Within 30s cooldown, must NOT hit the broken CDN again
    vi.advanceTimersByTime(15_000)
    const duringCooldown = await fetchAppReleasesSummary(fetchMock, cdnBase)
    expect(cdnCalls).toBe(1)
    expect(duringCooldown?.source).toBe('github')

    // After 30s cooldown, retries CDN and recovers
    cdnHealthy = true
    vi.advanceTimersByTime(15_000)
    const recovered = await fetchAppReleasesSummary(fetchMock, cdnBase)
    expect(cdnCalls).toBe(2)
    expect(recovered?.source).toBe('cdn')
    expect(recovered?.stable?.version).toBe('3.0.4')
  })

  it('N2: respects prerelease:true from index and hides prereleases older than newest stable', () => {
    const flaggedPrerelease = buildSummaryFromCdnIndex(
      {
        schemaVersion: 1,
        releases: [
          {
            tag: 'v4.0.0',
            runtime: 'flutter',
            prerelease: true,
            publishedAt: '2026-12-28T08:00:00Z',
            assets: [
              {
                name: 'keytao-app-4.0.0-macos-arm64.dmg',
                size: 51_000_000,
                sha256: 'a'.repeat(64),
                url: 'https://dl.keytao.rea.ink/releases/app/v4.0.0/keytao-app-4.0.0-macos-arm64.dmg',
              },
            ],
          },
          {
            tag: 'v3.0.4',
            runtime: 'flutter',
            prerelease: false,
            publishedAt: '2026-12-27T08:00:00Z',
            assets: [
              {
                name: 'keytao-app-3.0.4-macos-arm64.dmg',
                size: 49_000_000,
                sha256: 'b'.repeat(64),
                url: 'https://dl.keytao.rea.ink/releases/app/v3.0.4/keytao-app-3.0.4-macos-arm64.dmg',
              },
            ],
          },
        ],
      },
      'https://dl.keytao.rea.ink'
    )
    expect(flaggedPrerelease?.stable?.version).toBe('3.0.4')
    expect(flaggedPrerelease?.alpha?.version).toBe('4.0.0')
    expect(flaggedPrerelease?.alpha?.prerelease).toBe(true)
    expect(shouldShowV4DirectUpgradeNote(flaggedPrerelease)).toBe(false)

    const olderAlpha = buildSummaryFromCdnIndex(
      makeCdnAppIndex('4.0.0', '4.0.0-alpha.1'),
      'https://dl.keytao.rea.ink'
    )
    expect(olderAlpha?.stable?.version).toBe('4.0.0')
    expect(olderAlpha?.alpha).toBeNull()
  })
})
