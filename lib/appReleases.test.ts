import { describe, expect, it, vi } from 'vitest'
import {
  buildSummaryFromCdnIndex,
  buildSummaryFromGithubReleases,
  classifyAppAssets,
  fetchAppReleasesSummary,
  fetchCdnKeytaoSchemeRelease,
} from './appReleases'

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
})
