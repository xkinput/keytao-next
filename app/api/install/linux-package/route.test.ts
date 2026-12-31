import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import {
  buildCatalogFromCdnIndex,
  formatLinuxPackageLine,
  parseLinuxPackageQuery,
  resolveLinuxPackage,
} from '@/lib/appReleases'
import * as appReleases from '@/lib/appReleases'
import { GET } from './route'

const SHA_STABLE = 'a'.repeat(64)
const SHA_ALPHA = 'b'.repeat(64)
const SHA_OLD = 'c'.repeat(64)

function makeTestCatalog() {
  const catalog = buildCatalogFromCdnIndex(
    {
      schemaVersion: 1,
      releases: [
        {
          tag: 'v4.0.0-alpha.4',
          runtime: 'flutter',
          prerelease: true,
          assets: [
            {
              name: 'keytao-app-4.0.0-alpha.4-linux-arm64.rpm',
              size: 40_000_000,
              sha256: SHA_ALPHA,
              url: 'https://dl.keytao.rea.ink/releases/app/v4.0.0-alpha.4/keytao-app-4.0.0-alpha.4-linux-arm64.rpm',
            },
          ],
        },
        {
          tag: 'v3.0.4',
          runtime: 'flutter',
          prerelease: false,
          assets: [
            {
              name: 'keytao-app-3.0.4-linux-x64.deb',
              size: 38_000_000,
              sha256: SHA_STABLE,
              url: 'https://dl.keytao.rea.ink/releases/app/v3.0.4/keytao-app-3.0.4-linux-x64.deb',
            },
          ],
        },
        {
          tag: 'exact-v3.0.3',
          runtime: 'exact',
          prerelease: false,
          assets: [
            {
              name: 'keytao-app-3.0.3-linux-x64.deb',
              size: 100,
              sha256: '0'.repeat(64),
            },
          ],
        },
        {
          tag: 'v3.0.3',
          runtime: 'flutter',
          prerelease: false,
          assets: [
            {
              name: 'keytao-app-3.0.3-linux-x64.deb',
              size: 37_000_000,
              sha256: SHA_OLD,
            },
          ],
        },
      ],
    },
    'https://dl.keytao.rea.ink'
  )
  if (!catalog) throw new Error('expected non-null test catalog')
  return catalog
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('GET /api/install/linux-package', () => {
  it('validates query parameters and rejects invalid combinations', () => {
    expect(parseLinuxPackageQuery(new URLSearchParams('arch=x64&format=deb'))).toEqual({
      channel: 'stable',
      version: null,
      arch: 'x64',
      format: 'deb',
    })
    expect(
      parseLinuxPackageQuery(new URLSearchParams('channel=alpha&arch=arm64&format=rpm'))
    ).toEqual({
      channel: 'alpha',
      version: null,
      arch: 'arm64',
      format: 'rpm',
    })
    expect(
      parseLinuxPackageQuery(new URLSearchParams('version=v3.0.3&arch=x64&format=deb'))
    ).toEqual({
      channel: 'stable',
      version: '3.0.3',
      arch: 'x64',
      format: 'deb',
    })
    expect(parseLinuxPackageQuery(new URLSearchParams('arch=armv7&format=deb'))).toBeNull()
    expect(parseLinuxPackageQuery(new URLSearchParams('arch=x64&format=pkg'))).toBeNull()
    expect(
      parseLinuxPackageQuery(new URLSearchParams('channel=nightly&arch=x64&format=deb'))
    ).toBeNull()
    expect(
      parseLinuxPackageQuery(new URLSearchParams('version=../bad&arch=x64&format=deb'))
    ).toBeNull()
  })

  it('resolves stable, alpha, and older versions into 4-field pipe-delimited plain text', () => {
    const catalog = makeTestCatalog()

    const stable = resolveLinuxPackage(catalog, {
      channel: 'stable',
      version: null,
      arch: 'x64',
      format: 'deb',
    })
    expect(stable).not.toBeNull()
    expect(formatLinuxPackageLine(stable!)).toBe(
      `3.0.4|https://dl.keytao.rea.ink/releases/app/v3.0.4/keytao-app-3.0.4-linux-x64.deb|https://github.com/xkinput/keytao-app/releases/download/v3.0.4/keytao-app-3.0.4-linux-x64.deb|${SHA_STABLE}\n`
    )

    const alpha = resolveLinuxPackage(catalog, {
      channel: 'alpha',
      version: null,
      arch: 'arm64',
      format: 'rpm',
    })
    expect(alpha).not.toBeNull()
    expect(formatLinuxPackageLine(alpha!)).toBe(
      `4.0.0-alpha.4|https://dl.keytao.rea.ink/releases/app/v4.0.0-alpha.4/keytao-app-4.0.0-alpha.4-linux-arm64.rpm|https://github.com/xkinput/keytao-app/releases/download/v4.0.0-alpha.4/keytao-app-4.0.0-alpha.4-linux-arm64.rpm|${SHA_ALPHA}\n`
    )

    const older = resolveLinuxPackage(catalog, {
      channel: 'stable',
      version: '3.0.3',
      arch: 'x64',
      format: 'deb',
    })
    expect(older).not.toBeNull()
    expect(formatLinuxPackageLine(older!)).toBe(
      `3.0.3|https://dl.keytao.rea.ink/releases/app/v3.0.3/keytao-app-3.0.3-linux-x64.deb|https://github.com/xkinput/keytao-app/releases/download/v3.0.3/keytao-app-3.0.3-linux-x64.deb|${SHA_OLD}\n`
    )
  })

  it('for channel= skips releases missing the Linux file or SHA-256, while version= stays exact', () => {
    const catalog = buildCatalogFromCdnIndex(
      {
        schemaVersion: 1,
        releases: [
          {
            tag: 'v3.0.6',
            runtime: 'flutter',
            prerelease: false,
            assets: [
              {
                name: 'keytao-app-3.0.6-android-arm64-release.apk',
                size: 50_000_000,
                sha256: SHA_STABLE,
              },
            ],
          },
          {
            tag: 'v3.0.5',
            runtime: 'flutter',
            prerelease: false,
            assets: [
              {
                name: 'keytao-app-3.0.5-linux-x64.deb',
                size: 40_000_000,
                sha256: null,
              },
            ],
          },
          {
            tag: 'v3.0.4',
            runtime: 'flutter',
            prerelease: false,
            assets: [
              {
                name: 'keytao-app-3.0.4-linux-x64.deb',
                size: 38_000_000,
                sha256: SHA_STABLE,
              },
              {
                name: 'keytao-app-3.0.4-linux-x64.rpm',
                size: 39_000_000,
                sha256: SHA_OLD,
              },
            ],
          },
          {
            tag: 'v4.0.0-alpha.6',
            runtime: 'flutter',
            prerelease: true,
            assets: [
              {
                name: 'keytao-app-4.0.0-alpha.6-android-arm64-release.apk',
                size: 50_000_000,
                sha256: SHA_ALPHA,
              },
            ],
          },
          {
            tag: 'v4.0.0-alpha.5',
            runtime: 'flutter',
            prerelease: true,
            assets: [
              {
                name: 'keytao-app-4.0.0-alpha.5-linux-x64.rpm',
                size: 41_000_000,
                sha256: SHA_ALPHA,
              },
            ],
          },
        ],
      },
      'https://dl.keytao.rea.ink'
    )
    if (!catalog) throw new Error('expected non-null catalog')

    // channel=stable falls back past mobile-only v3.0.6 and no-sha v3.0.5 to v3.0.4
    expect(
      resolveLinuxPackage(catalog, { channel: 'stable', version: null, arch: 'x64', format: 'deb' })?.version
    ).toBe('3.0.4')
    expect(
      resolveLinuxPackage(catalog, { channel: 'stable', version: null, arch: 'x64', format: 'rpm' })?.version
    ).toBe('3.0.4')

    // channel=alpha falls back past mobile-only v4.0.0-alpha.6 to v4.0.0-alpha.5
    expect(
      resolveLinuxPackage(catalog, { channel: 'alpha', version: null, arch: 'x64', format: 'rpm' })?.version
    ).toBe('4.0.0-alpha.5')

    // once the stable release is newer than every test version, channel=alpha gets it too
    const withStable4 = buildCatalogFromCdnIndex(
      {
        releases: [
          { tag: 'v4.0.0-alpha.5', runtime: 'flutter', prerelease: true, assets: [
            { name: 'keytao-app-4.0.0-alpha.5-linux-x64.rpm', size: 41_000_000, sha256: SHA_ALPHA },
          ] },
          { tag: 'v4.0.0', runtime: 'flutter', prerelease: false, assets: [
            { name: 'keytao-app-4.0.0-linux-x64.rpm', size: 41_000_000, sha256: SHA_STABLE },
          ] },
        ],
      },
      'https://dl.keytao.rea.ink'
    )
    expect(
      resolveLinuxPackage(withStable4!, { channel: 'alpha', version: null, arch: 'x64', format: 'rpm' })?.version
    ).toBe('4.0.0')

    // version= stays exact: missing sha256 or missing file returns null (404)
    expect(
      resolveLinuxPackage(catalog, { channel: 'stable', version: '3.0.5', arch: 'x64', format: 'deb' })
    ).toBeNull()
    expect(
      resolveLinuxPackage(catalog, { channel: 'stable', version: '3.0.6', arch: 'x64', format: 'deb' })
    ).toBeNull()
  })

  it('returns 200 text/plain for valid matches, 404 empty body when missing, and 400 on bad params', async () => {
    vi.spyOn(appReleases, 'fetchAppReleasesCatalog').mockResolvedValue(makeTestCatalog())

    const okRes = await GET(
      new NextRequest('https://keytao.rea.ink/api/install/linux-package?channel=stable&arch=x64&format=deb')
    )
    expect(okRes.status).toBe(200)
    expect(okRes.headers.get('content-type')).toContain('text/plain')
    expect(await okRes.text()).toBe(
      `3.0.4|https://dl.keytao.rea.ink/releases/app/v3.0.4/keytao-app-3.0.4-linux-x64.deb|https://github.com/xkinput/keytao-app/releases/download/v3.0.4/keytao-app-3.0.4-linux-x64.deb|${SHA_STABLE}\n`
    )

    const oldRes = await GET(
      new NextRequest('https://keytao.rea.ink/api/install/linux-package?version=3.0.3&arch=x64&format=deb')
    )
    expect(oldRes.status).toBe(200)
    expect(await oldRes.text()).toContain(`3.0.3|https://dl.keytao.rea.ink/releases/app/v3.0.3/`)

    const missingRes = await GET(
      new NextRequest('https://keytao.rea.ink/api/install/linux-package?channel=stable&arch=arm64&format=rpm')
    )
    expect(missingRes.status).toBe(404)
    expect(await missingRes.text()).toBe('')

    const badRes = await GET(
      new NextRequest('https://keytao.rea.ink/api/install/linux-package?channel=bogus&arch=x64&format=deb')
    )
    expect(badRes.status).toBe(400)
    expect(await badRes.text()).toBe('')
  })

  it('returns 502 empty body when upstream release metadata is unavailable', async () => {
    vi.spyOn(appReleases, 'fetchAppReleasesCatalog').mockResolvedValue(null)

    const res = await GET(
      new NextRequest('https://keytao.rea.ink/api/install/linux-package?channel=stable&arch=x64&format=deb')
    )
    expect(res.status).toBe(502)
    expect(await res.text()).toBe('')
  })

  it('cools down failed GitHub fallback requests for 30s and serves stale value if present', async () => {
    vi.useFakeTimers()
    try {
      // Cold failure: 5 requests during total outage trigger only 1 GitHub fetch
      let ghColdCalls = 0
      const coldBase = 'https://gh-cooldown-cold.keytao.example'
      const coldFetch = vi.fn(async (url: string | URL | Request) => {
        if (String(url).includes('api.github.com')) ghColdCalls++
        return new Response('down', { status: 503 })
      }) as unknown as typeof fetch

      for (let i = 0; i < 5; i++) {
        expect(await appReleases.fetchAppReleasesCatalog(coldFetch, coldBase)).toBeNull()
      }
      expect(ghColdCalls).toBe(1)

      // After 30s cooldown, GitHub is retried once
      vi.advanceTimersByTime(30_001)
      expect(await appReleases.fetchAppReleasesCatalog(coldFetch, coldBase)).toBeNull()
      expect(ghColdCalls).toBe(2)

      // Stale value served during cooldown after GitHub fails
      let ghWarmCalls = 0
      let ghHealthy = true
      const warmBase = 'https://gh-cooldown-warm.keytao.example'
      const warmFetch = vi.fn(async (url: string | URL | Request) => {
        if (String(url).includes('index.json')) return new Response('down', { status: 503 })
        ghWarmCalls++
        if (ghHealthy) {
          return new Response(
            JSON.stringify([
              {
                tag_name: 'v3.0.4',
                prerelease: false,
                draft: false,
                assets: [
                  {
                    name: 'keytao-app-3.0.4-linux-x64.deb',
                    size: 1000,
                    browser_download_url:
                      'https://github.com/xkinput/keytao-app/releases/download/v3.0.4/keytao-app-3.0.4-linux-x64.deb',
                    digest: `sha256:${SHA_STABLE}`,
                  },
                ],
              },
            ]),
            { status: 200 }
          )
        }
        return new Response('rate limited', { status: 403 })
      }) as unknown as typeof fetch

      const first = await appReleases.fetchAppReleasesCatalog(warmFetch, warmBase)
      expect(first?.summary.stable?.version).toBe('3.0.4')
      expect(ghWarmCalls).toBe(1)

      // Expire TTL and fail GitHub: should attempt once, then serve stale without calling GitHub for 30s
      ghHealthy = false
      vi.advanceTimersByTime(30_001)
      for (let i = 0; i < 4; i++) {
        const stale = await appReleases.fetchAppReleasesCatalog(warmFetch, warmBase)
        expect(stale?.summary.stable?.version).toBe('3.0.4')
      }
      expect(ghWarmCalls).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reuses the same CDN fetch and cache between summary and catalog lookups', async () => {
    const cdnBase = 'https://cache-reuse-test.keytao.example'
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          schemaVersion: 1,
          releases: [
            {
              tag: 'v3.0.4',
              runtime: 'flutter',
              prerelease: false,
              assets: [
                {
                  name: 'keytao-app-3.0.4-linux-x64.deb',
                  size: 38_000_000,
                  sha256: SHA_STABLE,
                  url: 'https://dl.keytao.rea.ink/releases/app/v3.0.4/keytao-app-3.0.4-linux-x64.deb',
                },
              ],
            },
          ],
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch

    const summary = await appReleases.fetchAppReleasesSummary(fetchMock, cdnBase)
    const catalog = await appReleases.fetchAppReleasesCatalog(fetchMock, cdnBase)
    expect(summary?.stable?.version).toBe('3.0.4')
    expect(catalog?.releases).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
