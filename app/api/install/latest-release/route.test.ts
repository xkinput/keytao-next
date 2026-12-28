import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const originalFetch = globalThis.fetch
const originalCdnBase = process.env.CDN_PUBLIC_BASE_URL

afterEach(() => {
  globalThis.fetch = originalFetch
  if (originalCdnBase === undefined) {
    delete process.env.CDN_PUBLIC_BASE_URL
  } else {
    process.env.CDN_PUBLIC_BASE_URL = originalCdnBase
  }
  vi.restoreAllMocks()
})

describe('install release API routes', () => {
  it('returns Cache-Control: no-cache on /api/install/app-release', async () => {
    process.env.CDN_PUBLIC_BASE_URL = 'https://cdn-route-app.test'
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          schemaVersion: 1,
          releases: [
            {
              tag: 'v3.0.5',
              runtime: 'flutter',
              prerelease: false,
              publishedAt: '2026-12-28T08:00:00Z',
              assets: [
                {
                  name: 'keytao-app-3.0.5-macos-arm64.dmg',
                  size: 50_000_000,
                  sha256: 'a'.repeat(64),
                  url: 'https://dl.keytao.rea.ink/releases/app/v3.0.5/keytao-app-3.0.5-macos-arm64.dmg',
                },
              ],
            },
          ],
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch

    const { GET } = await import('../app-release/route')
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-cache')
  })

  it('returns Cache-Control: no-cache and keeps version/date/size/url from one source on /api/install/latest-release', async () => {
    process.env.CDN_PUBLIC_BASE_URL = 'https://cdn-route-scheme.test'
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('https://cdn-route-scheme.test/schemes/manifest.json')) {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            schemes: {
              keytao: {
                version: 'v1.4.8',
                name: 'KeyTao v1.4.8',
                publishedAt: '',
                body: '',
                url: 'https://dl.keytao.rea.ink/schemes/packages/schemes/keytao/v1.4.8/keytao-v1.4.8.zip',
                size: 1_600_000,
                sha256: 'b'.repeat(64),
              },
            },
          }),
          { status: 200 }
        )
      }
      if (url.includes('api.github.com')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v1.4.9',
            name: 'KeyTao v1.4.9',
            published_at: '2026-12-28T12:00:00Z',
            body: 'GitHub newer notes',
            assets: [
              {
                name: 'keytao-v1.4.9.zip',
                size: 1_700_000,
                browser_download_url: 'https://github.com/xkinput/KeyTao/releases/download/v1.4.9/keytao-v1.4.9.zip',
              },
            ],
          }),
          { status: 200 }
        )
      }
      return new Response('Not Found', { status: 404 })
    }) as unknown as typeof fetch

    const { GET } = await import('./route')
    const res = await GET(new NextRequest('http://localhost/api/install/latest-release'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-cache')

    const body = await res.json()
    // Primary source is CDN (v1.4.8), so top-level fields must NOT pull GitHub v1.4.9's publishedAt or body
    expect(body.version).toBe('v1.4.8')
    expect(body.publishedAt).toBe('')
    expect(body.body).toBe('')
    expect(body.cdn.version).toBe('v1.4.8')
    expect(body.cdn.publishedAt).toBe('')
    expect(body.github.version).toBe('v1.4.9')
    expect(body.github.publishedAt).toBe('2026-12-28T12:00:00Z')
    expect(body.github.size).toBe(1_700_000)
  })

  it('F2: does not query GitHub or Gitee when CDN already supplies download and mirror links', async () => {
    process.env.CDN_PUBLIC_BASE_URL = 'https://cdn-route-f2.test'
    let mirrorCalls = 0
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('https://cdn-route-f2.test/schemes/manifest.json')) {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            schemes: {
              keytao: {
                version: 'v1.4.9',
                name: 'KeyTao v1.4.9',
                publishedAt: '2026-12-28T08:00:00Z',
                body: 'Release notes',
                url: 'https://dl.keytao.rea.ink/schemes/packages/schemes/keytao/v1.4.9/keytao-v1.4.9.zip',
                fallbackUrl: 'https://github.com/xkinput/KeyTao/releases/download/v1.4.9/keytao-v1.4.9.zip',
                giteeFallbackUrl: 'https://gitee.com/xkinput/KeyTao/releases/download/v1.4.9/keytao-v1.4.9.zip',
                size: 1_600_000,
                sha256: 'c'.repeat(64),
              },
            },
          }),
          { status: 200 }
        )
      }
      mirrorCalls++
      // Simulate hanging mirrors
      return await new Promise<Response>(() => {})
    }) as unknown as typeof fetch

    const { GET } = await import('./route')
    const res = await GET(new NextRequest('http://localhost/api/install/latest-release'))
    expect(res.status).toBe(200)
    expect(mirrorCalls).toBe(0)

    const body = await res.json()
    expect(body.version).toBe('v1.4.9')
    expect(body.cdn.downloadUrl).toBe(
      'https://dl.keytao.rea.ink/schemes/packages/schemes/keytao/v1.4.9/keytao-v1.4.9.zip'
    )
    expect(body.github.downloadUrl).toBe(
      'https://github.com/xkinput/KeyTao/releases/download/v1.4.9/keytao-v1.4.9.zip'
    )
    expect(body.gitee.downloadUrl).toBe(
      'https://gitee.com/xkinput/KeyTao/releases/download/v1.4.9/keytao-v1.4.9.zip'
    )
  })

  it('F1: /api/install/ios-latest refuses to redirect to untrusted hosts from CDN or upstream', async () => {
    process.env.CDN_PUBLIC_BASE_URL = 'https://cdn-route-ios-f1.test'
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('https://cdn-route-ios-f1.test/schemes/manifest.json')) {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            schemes: {
              keytao: {
                version: 'v1.4.9',
                url: 'https://evil.example/keytao.zip',
              },
            },
          }),
          { status: 200 }
        )
      }
      return new Response(
        JSON.stringify({
          assets: [
            {
              name: 'keytao-v1.4.9.zip',
              browser_download_url: 'https://evil.example/upstream.zip',
            },
          ],
        }),
        { status: 200 }
      )
    }) as unknown as typeof fetch

    const { GET } = await import('../ios-latest/route')
    const res = await GET(new NextRequest('http://localhost/api/install/ios-latest'))
    expect(res.status).toBe(502)
  })
})
