import { beforeEach, describe, expect, it, vi } from 'vitest'
import { handleCdnRequest, normalizeObjectKey, type Env } from './index'

const uuid = '12345678-1234-1234-1234-123456789abc'
const themeKey = `market/themes/${uuid}.json`
const keyboardKey = `market/keyboards/${uuid}.json`
const schemeKey = `market/schemes/${uuid}.zip`
const pictureJpgKey = `market/pictures/${uuid}.jpg`
const picturePngKey = `market/pictures/${uuid}.png`
const picturePreviewJpgKey = `market/pictures/${uuid}-480.jpg`
const picturePreviewPngKey = `market/pictures/${uuid}-480.png`
const sha256Hex = 'cd'.repeat(32)
const sha256Buf = new Uint8Array(32).fill(0xcd).buffer

const bucket = {
  head: vi.fn(),
  get: vi.fn(),
}
const env: Env = { BUCKET: bucket }

beforeEach(() => {
  vi.resetAllMocks()
})

describe('public CDN Worker market files', () => {
  it('accepts valid market keys and rejects malformed or private paths', () => {
    expect(normalizeObjectKey(`/${themeKey}`)).toBe(themeKey)
    expect(normalizeObjectKey(`/${keyboardKey}`)).toBe(keyboardKey)
    expect(normalizeObjectKey(`/${schemeKey}`)).toBe(schemeKey)

    expect(normalizeObjectKey(`/market/themes/${uuid}.zip`)).toBeNull()
    expect(normalizeObjectKey(`/market/schemes/${uuid}.json`)).toBeNull()
    expect(normalizeObjectKey(`/market/themes/evil.html`)).toBeNull()
    expect(normalizeObjectKey(`/market/other/${uuid}.json`)).toBeNull()
    expect(normalizeObjectKey(`/scheme-packages/7/${uuid}.zip`)).toBeNull()
  })

  it('serves market JSON as JSON with 1-hour cache and nosniff, without attachment disposition', async () => {
    const body = JSON.stringify({ version: 3 })
    bucket.get.mockResolvedValue({
      size: body.length,
      httpEtag: '"theme-1"',
      checksums: { sha256: sha256Buf },
      httpMetadata: {
        contentType: 'text/html',
        cacheControl: 'public, max-age=31536000, immutable',
      },
      body: new Response(body).body,
    })

    const res = await handleCdnRequest(
      new Request(`https://dl.keytao.rea.ink/${themeKey}`),
      env,
      undefined,
      null,
    )

    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600, s-maxage=3600')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Content-Disposition')).toBeNull()
    expect(res.headers.get('X-Checksum-Sha256')).toBe(sha256Hex)
    expect(await res.text()).toBe(body)
  })

  it('serves market ZIP as attachment with harmless uuid filename, 1-hour cache and nosniff', async () => {
    const body = 'PK\x03\x04zip'
    bucket.get.mockResolvedValue({
      size: body.length,
      httpEtag: '"scheme-1"',
      checksums: { sha256: sha256Buf },
      httpMetadata: {
        contentType: 'text/html',
        cacheControl: 'public, max-age=31536000, immutable',
        contentDisposition: 'inline; filename="evil.html"',
      },
      body: new Response(body).body,
    })

    const res = await handleCdnRequest(
      new Request(`https://dl.keytao.rea.ink/${schemeKey}`),
      env,
      undefined,
      null,
    )

    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/zip')
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600, s-maxage=3600')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Content-Disposition')).toBe(
      `attachment; filename="${uuid}.zip"; filename*=UTF-8''${uuid}.zip`,
    )
    expect(res.headers.get('X-Checksum-Sha256')).toBe(sha256Hex)
  })

  it('accepts market picture keys (.jpg, .png, -480.jpg, -480.png) and rejects bad extensions', () => {
    expect(normalizeObjectKey(`/${pictureJpgKey}`)).toBe(pictureJpgKey)
    expect(normalizeObjectKey(`/${picturePngKey}`)).toBe(picturePngKey)
    expect(normalizeObjectKey(`/${picturePreviewJpgKey}`)).toBe(picturePreviewJpgKey)
    expect(normalizeObjectKey(`/${picturePreviewPngKey}`)).toBe(picturePreviewPngKey)

    expect(normalizeObjectKey(`/market/pictures/${uuid}-240.jpg`)).toBeNull()
    expect(normalizeObjectKey(`/market/pictures/${uuid}-240.png`)).toBeNull()
    expect(normalizeObjectKey(`/market/pictures/${uuid}.webp`)).toBeNull()
    expect(normalizeObjectKey(`/market/pictures/${uuid}.svg`)).toBeNull()
    expect(normalizeObjectKey(`/market/pictures/not-a-uuid.jpg`)).toBeNull()
  })

  it('serves market pictures inline with image content-type, nosniff and 1-hour market cache', async () => {
    for (const [key, expectedType] of [
      [pictureJpgKey, 'image/jpeg'],
      [picturePngKey, 'image/png'],
      [picturePreviewJpgKey, 'image/jpeg'],
      [picturePreviewPngKey, 'image/png'],
    ] as const) {
      const body = new Uint8Array([1, 2, 3, 4])
      bucket.get.mockResolvedValue({
        size: body.byteLength,
        httpEtag: '"pic-1"',
        checksums: { sha256: sha256Buf },
        httpMetadata: {
          contentType: 'text/html',
          cacheControl: 'public, max-age=31536000, immutable',
          contentDisposition: 'attachment; filename="evil.html"',
        },
        body: new Response(body).body,
      })

      const res = await handleCdnRequest(
        new Request(`https://dl.keytao.rea.ink/${key}`),
        env,
        undefined,
        null,
      )

      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toBe(expectedType)
      expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600, s-maxage=3600')
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
      expect(res.headers.get('Content-Disposition')).toBe('inline')
      expect(res.headers.get('X-Checksum-Sha256')).toBe(sha256Hex)
    }
  })

  it('accepts market preview index and valid preview webp paths, rejecting invalid preview keys', () => {
    expect(normalizeObjectKey('/market/previews/index.json')).toBe('market/previews/index.json')

    const validPreviewNames = [
      'card',
      'pc-light',
      'pc-dark',
      'phone-light',
      'phone-dark',
      'letters-light',
      'letters-dark',
      'numbers-light',
      'numbers-dark',
      'symbols-light',
      'symbols-dark',
    ]
    for (const name of validPreviewNames) {
      const key = `market/previews/item_12345678/0123456789abcdef-r1/${name}.webp`
      expect(normalizeObjectKey(`/${key}`)).toBe(key)
    }
    expect(
      normalizeObjectKey('/market/previews/aB-_0123456789/abcdef0123456789-r999/card.webp'),
    ).toBe('market/previews/aB-_0123456789/abcdef0123456789-r999/card.webp')

    // Reject invalid item IDs, dir formats, renderer numbers, names, and extensions
    expect(normalizeObjectKey('/market/previews/short7/0123456789abcdef-r1/card.webp')).toBeNull()
    expect(
      normalizeObjectKey(`/market/previews/${'a'.repeat(65)}/0123456789abcdef-r1/card.webp`),
    ).toBeNull()
    expect(normalizeObjectKey('/market/previews/item_12345678/0123456789abcdef-r0/card.webp')).toBeNull()
    expect(normalizeObjectKey('/market/previews/item_12345678/0123456789abcdef-r01/card.webp')).toBeNull()
    expect(normalizeObjectKey('/market/previews/item_12345678/0123456789abcdef-r1000/card.webp')).toBeNull()
    expect(normalizeObjectKey('/market/previews/item_12345678/0123456789ABCDEF-r1/card.webp')).toBeNull()
    expect(normalizeObjectKey('/market/previews/item_12345678/0123456789abcde-r1/card.webp')).toBeNull()
    expect(normalizeObjectKey('/market/previews/item_12345678/0123456789abcdef-r1/other.webp')).toBeNull()
    expect(normalizeObjectKey('/market/previews/item_12345678/0123456789abcdef-r1/card.png')).toBeNull()
    expect(normalizeObjectKey('/market/previews/item_12345678/0123456789abcdef-r1/card.WEBP')).toBeNull()
    expect(normalizeObjectKey('/market/previews/index.json.bak')).toBeNull()
    expect(normalizeObjectKey('/market/previews/other.json')).toBeNull()
    expect(normalizeObjectKey('/market/previews/item_12345678/0123456789abcdef-r1/../card.webp')).toBeNull()
  })

  it('serves market preview index with manifest rules at 60 s cache and no disposition', async () => {
    const body = JSON.stringify({ version: 1, items: {} })
    bucket.get.mockResolvedValue({
      size: body.length,
      httpEtag: '"preview-idx-1"',
      httpMetadata: {
        contentType: 'text/html',
        cacheControl: 'public, max-age=31536000, immutable',
        contentDisposition: 'attachment; filename="index.json"',
      },
      body: new Response(body).body,
    })

    const res = await handleCdnRequest(
      new Request('https://dl.keytao.rea.ink/market/previews/index.json'),
      env,
      undefined,
      null,
    )

    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
    expect(res.headers.get('Cache-Control')).toBe(
      'public, max-age=60, s-maxage=60, stale-while-revalidate=120',
    )
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Content-Disposition')).toBeNull()
    expect(await res.text()).toBe(body)
  })

  it('serves market preview webp pictures inline with image/webp and 1-hour cache', async () => {
    const key = 'market/previews/item_12345678/0123456789abcdef-r2/card.webp'
    const body = new Uint8Array([0x52, 0x49, 0x46, 0x46])
    bucket.get.mockResolvedValue({
      size: body.byteLength,
      httpEtag: '"preview-pic-1"',
      checksums: { sha256: sha256Buf },
      httpMetadata: {
        contentType: 'text/html',
        cacheControl: 'public, max-age=31536000, immutable',
        contentDisposition: 'attachment; filename="evil.html"',
      },
      body: new Response(body).body,
    })

    const res = await handleCdnRequest(
      new Request(`https://dl.keytao.rea.ink/${key}`),
      env,
      undefined,
      null,
    )

    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/webp')
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600, s-maxage=3600')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Content-Disposition')).toBe('inline')
    expect(res.headers.get('X-Checksum-Sha256')).toBe(sha256Hex)
  })
})
