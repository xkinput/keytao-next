import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mockAuth = vi.hoisted(() => ({
  getSession: vi.fn<() => Promise<{ id: number; name: string } | null>>(async () => null),
}))

const mockRateLimit = vi.hoisted(() => ({
  consumeRateLimit: vi.fn<
    (key: string, opts: { limit: number; windowMs: number }) => Promise<{
      allowed: boolean
      retryAfterMs: number
      count: number
    }>
  >(async () => ({ allowed: true, retryAfterMs: 0, count: 1 })),
}))

vi.mock('@/lib/auth', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth')>('@/lib/auth')
  return {
    ...actual,
    getSession: mockAuth.getSession,
  }
})

vi.mock('@/lib/sharedRateLimit', () => ({
  consumeRateLimit: mockRateLimit.consumeRateLimit,
}))

import { prisma } from '@/lib/prisma'
import { resetPredictionGuardState } from '@/lib/services/aiPredictGuard'
import {
  cleanMarketText,
  decodeMarketCursor,
  deriveAnonymousDownloadActorKey,
  deriveAuthorId,
  encodeMarketCursor,
  formatAuthorName,
  isValidBackgroundImageId,
  MARKET_DOWNLOAD_RATE_LIMIT,
  MARKET_KEYBOARD_MAX_CONTENT_BYTES,
  MARKET_LIKE_RATE_LIMIT,
  MARKET_MARKS_MAX_ITEMS,
  MARKET_MAX_DOWNLOADS_PER_USER_ITEM,
  MARKET_THEME_MAX_CONTENT_BYTES,
  MARKET_UPLOAD_MAX_REQUEST_BYTES,
  MarketError,
  parseMarketDownloadPlatform,
  parseMarketSort,
  reportMarketItem,
  userDownloadActorKey,
  validateAndApplyMarketPatch,
  validateAndNormalizeMarketUpload,
} from '@/lib/services/market'
import { readLimitedJson, RequestBodyTooLargeError } from '@/lib/limitedJsonBody'
import { GET as listItemsRoute } from '@/app/api/market/items/route'
import { POST as downloadItemRoute } from '@/app/api/market/items/[id]/download/route'
import { PUT as likeItemRoute } from '@/app/api/market/items/[id]/like/route'
import { GET as listMarksRoute } from '@/app/api/market/marks/route'

function validThemeJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 3,
    meta: { id: 'my.ocean', name: 'Old Local Name', author: 'Designer' },
    light: {
      pc: { panel: { backgroundImage: 'ink-mist' } },
      mobile: {
        keyboard: {
          backgroundImage:
            'custom-f80ae9090305f6bd85369eb7bc27d3043777686b797c73c12c6bc2bad96c913d',
        },
      },
    },
    dark: {
      pc: { panel: { backgroundImage: '' } },
    },
    ...overrides,
  })
}

function validKeyboardJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 2,
    meta: { id: 'my.qwerty', name: 'Old KB' },
    rows: [
      [
        { label: 'q', value: 'q', hint: 'https://example.com/help' },
        { label: 'w', value: '/usr/local/bin' },
      ],
    ],
    ...overrides,
  })
}

function expectMarketError(fn: () => unknown, status: number, code: string) {
  try {
    fn()
    expect.unreachable(`Expected MarketError(${status}, ${code})`)
  } catch (error) {
    expect(error).toBeInstanceOf(MarketError)
    expect((error as MarketError).status).toBe(status)
    expect((error as MarketError).code).toBe(code)
  }
}

describe('market validation & helpers', () => {
  it('accepts valid theme and keyboard uploads, rewrites metadata, and hashes stored text', () => {
    const theme = validateAndNormalizeMarketUpload({
      kind: 'theme',
      name: '  \u202E深海蓝\t\n ',
      description: '清爽配色\u200E，适合日常打字\u0007',
      content: validThemeJson(),
    })

    expect(theme.kind).toBe('theme')
    expect(theme.name).toBe('深海蓝')
    expect(theme.description).toBe('清爽配色，适合日常打字')
    expect(theme.formatVersion).toBe(3)
    const parsedTheme = JSON.parse(theme.content) as { meta: { name: string; description?: string } }
    expect(parsedTheme.meta.name).toBe('深海蓝')
    expect(parsedTheme.meta.description).toBe('清爽配色，适合日常打字')
    expect(theme.contentBytes).toBe(Buffer.byteLength(theme.content, 'utf8'))
    expect(theme.contentHash).toBe(createHash('sha256').update(theme.content, 'utf8').digest('hex'))

    const keyboard = validateAndNormalizeMarketUpload({
      kind: 'keyboard',
      name: '极简 26 键',
      description: '',
      content: validKeyboardJson(),
    })
    expect(keyboard.kind).toBe('keyboard')
    expect(keyboard.formatVersion).toBe(2)
    expect(keyboard.description).toBe('')
    const parsedKb = JSON.parse(keyboard.content) as { meta: { name: string; description?: string } }
    expect(parsedKb.meta.name).toBe('极简 26 键')
    expect(parsedKb.meta.description).toBeUndefined()
    // URLs and file paths on keys are allowed.
    expect(keyboard.content).toContain('https://example.com/help')
    expect(keyboard.content).toContain('/usr/local/bin')
  })

  it('rejects unknown envelope keys including picture/asset fields', () => {
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: 'Test',
          description: '',
          content: validThemeJson(),
          assets: [],
        }),
      400,
      'invalid',
    )
    expectMarketError(() => validateAndNormalizeMarketUpload(null), 400, 'invalid')
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'font',
          name: 'Test',
          content: validThemeJson(),
        }),
      400,
      'invalid',
    )
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: 'Test',
          content: { version: 3 },
        }),
      400,
      'invalid',
    )
  })

  it('enforces JSON content byte size limits for theme (64 KiB) and keyboard (256 KiB)', () => {
    const bigTheme = JSON.stringify({
      version: 3,
      meta: { name: 'big' },
      pad: 'a'.repeat(MARKET_THEME_MAX_CONTENT_BYTES),
    })
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: 'Big Theme',
          content: bigTheme,
        }),
      413,
      'too_large',
    )

    const bigKb = JSON.stringify({
      version: 2,
      meta: { name: 'big' },
      rows: [[{ label: 'a' }]],
      pad: 'a'.repeat(MARKET_KEYBOARD_MAX_CONTENT_BYTES),
    })
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: 'Big KB',
          content: bigKb,
        }),
      413,
      'too_large',
    )
  })

  it('enforces JSON nesting depth <= 8 for themes and <= 12 for keyboards', () => {
    const buildNestedObject = (levels: number) => {
      let node: Record<string, unknown> = { leaf: 'ok' }
      // Root is level 1; wrapping (levels - 2) times plus root gives exact container depth.
      for (let i = 0; i < levels - 2; i++) {
        node = { n: node }
      }
      return node
    }

    const buildNestedTheme = (levels: number) =>
      JSON.stringify({ version: 3, meta: { id: 'my.depth' }, deep: buildNestedObject(levels) })

    // Theme depth 8 passes; depth 9 fails.
    const okTheme = validateAndNormalizeMarketUpload({
      kind: 'theme',
      name: 'Depth 8',
      content: buildNestedTheme(8),
    })
    expect(okTheme.name).toBe('Depth 8')

    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: 'Depth 9',
          content: buildNestedTheme(9),
        }),
      400,
      'invalid',
    )

    // Keyboard depth 9 and depth 12 pass; depth 13 fails.
    const okKb9 = validateAndNormalizeMarketUpload({
      kind: 'keyboard',
      name: 'Depth 9 KB',
      content: validKeyboardJson({ deep: buildNestedObject(9) }),
    })
    expect(okKb9.name).toBe('Depth 9 KB')

    const okKb12 = validateAndNormalizeMarketUpload({
      kind: 'keyboard',
      name: 'Depth 12 KB',
      content: validKeyboardJson({ deep: buildNestedObject(12) }),
    })
    expect(okKb12.name).toBe('Depth 12 KB')

    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: 'Depth 13 KB',
          content: validKeyboardJson({ deep: buildNestedObject(13) }),
        }),
      400,
      'invalid',
    )

    // Depth 13 inside a variant is also rejected (root=1, variants=2, variant=3, deep=4..13).
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: 'Depth 13 Variant KB',
          content: validKeyboardJson({
            variants: [{ id: 'v1', name: '变体', deep: buildNestedObject(11) }],
          }),
        }),
      400,
      'invalid',
    )
  })

  it('rejects themes/keyboards with missing, invalid, or reserved meta.id, NFC-colliding keys, or malformed keyboard rows', () => {
    // Missing meta.id
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: 'No Id',
          content: JSON.stringify({ version: 3, meta: { name: 'x' } }),
        }),
      400,
      'invalid',
    )
    // Invalid / reserved theme meta.id
    for (const badId of ['ab', '../bad', 'My.Upper', 'my.con', 'my.com1', 'lpt9.theme', 'my..id']) {
      expectMarketError(
        () =>
          validateAndNormalizeMarketUpload({
            kind: 'theme',
            name: 'Bad Theme Id',
            content: validThemeJson({ meta: { id: badId, name: 'x' } }),
          }),
        400,
        'invalid',
      )
    }
    // Missing / invalid / reserved keyboard meta.id
    for (const badId of ['', '../bad', '.leading', 'trailing.', 'my..kb', 'my.nul', 'my.LPT1']) {
      expectMarketError(
        () =>
          validateAndNormalizeMarketUpload({
            kind: 'keyboard',
            name: 'Bad KB Id',
            content: validKeyboardJson({ meta: { id: badId, name: 'x' } }),
          }),
        400,
        'invalid',
      )
    }
    // NFC-colliding keys in theme and keyboard
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: 'NFC Theme',
          content: '{"version":3,"meta":{"id":"my.nfc"},"\u00e9":1,"e\u0301":2}',
        }),
      400,
      'invalid',
    )
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: 'NFC KB',
          content:
            '{"version":2,"meta":{"id":"my.nfc"},"rows":[[{"label":"a"}]],"\u00e9":1,"e\u0301":2}',
        }),
      400,
      'invalid',
    )
    // Malformed keyboard rows (not lists of key objects with string label)
    for (const badRows of [[123], [[]], [[123]], [[{}]], [[{ label: 123 }]]]) {
      expectMarketError(
        () =>
          validateAndNormalizeMarketUpload({
            kind: 'keyboard',
            name: 'Bad Rows',
            content: validKeyboardJson({ rows: badRows }),
          }),
        400,
        'invalid',
      )
    }
  })

  it('caps keyboard key buttons at 2000 across rows, asciiRows, numberRows, symbolRows, and layers', () => {
    const makeRow = (count: number) => Array.from({ length: count }, () => ({ label: 'a' }))

    // Exactly 2000 keys across all layers passes.
    const ok2000 = validateAndNormalizeMarketUpload({
      kind: 'keyboard',
      name: '2000 Keys OK',
      content: validKeyboardJson({
        rows: [makeRow(500)],
        asciiRows: [makeRow(500)],
        numberRows: [makeRow(300)],
        symbolRows: [makeRow(300)],
        layers: { extra1: [makeRow(200)], extra2: [makeRow(200)] },
      }),
    })
    expect(ok2000.name).toBe('2000 Keys OK')

    // 2001 keys across all layers is rejected with 400 invalid.
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: '2001 Keys Too Many',
          content: validKeyboardJson({
            rows: [makeRow(500)],
            asciiRows: [makeRow(500)],
            numberRows: [makeRow(300)],
            symbolRows: [makeRow(300)],
            layers: { extra1: [makeRow(200)], extra2: [makeRow(201)] },
          }),
        }),
      400,
      'invalid',
    )
  })

  it('returns without writing when an unauthenticated report has no client IP', async () => {
    const req = new Request('http://localhost/api/market/items/demo/report', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'spam' }),
    })
    await expect(reportMarketItem('demo', req)).resolves.toBeUndefined()
  })

  it('rejects non-object JSON, wrong version, and mismatched top-level kind fields', () => {
    expectMarketError(
      () => validateAndNormalizeMarketUpload({ kind: 'theme', name: 'x', content: '[]' }),
      400,
      'invalid',
    )
    expectMarketError(
      () => validateAndNormalizeMarketUpload({ kind: 'theme', name: 'x', content: 'not json' }),
      400,
      'invalid',
    )
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: 'Wrong Version',
          content: validThemeJson({ version: 2 }),
        }),
      400,
      'invalid',
    )
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: 'Wrong KB Version',
          content: validKeyboardJson({ version: 3 }),
        }),
      400,
      'invalid',
    )
    // Theme carrying keyboard top-level section.
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: 'Hybrid Theme',
          content: validThemeJson({ rows: [[{ label: 'a' }]] }),
        }),
      400,
      'invalid',
    )
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: 'Legacy Keyboard Key',
          content: validThemeJson({ keyboard: {} }),
        }),
      400,
      'invalid',
    )
    // Keyboard carrying theme top-level section.
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: 'Hybrid KB',
          content: validKeyboardJson({ light: { pc: {} } }),
        }),
      400,
      'invalid',
    )
    // Keyboard without rows.
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: 'Empty KB',
          content: JSON.stringify({ version: 2, meta: { name: 'x' } }),
        }),
      400,
      'invalid',
    )
  })

  it('validates backgroundImage ids and rejects data:image anywhere', () => {
    expect(isValidBackgroundImageId('')).toBe(true)
    expect(isValidBackgroundImageId('ink-mist')).toBe(true)
    expect(
      isValidBackgroundImageId(
        'custom-f80ae9090305f6bd85369eb7bc27d3043777686b797c73c12c6bc2bad96c913d',
      ),
    ).toBe(true)
    expect(isValidBackgroundImageId('custom-short')).toBe(false)
    expect(isValidBackgroundImageId('../private')).toBe(false)
    expect(isValidBackgroundImageId('https://example.com/bg.png')).toBe(false)
    expect(isValidBackgroundImageId('A'.repeat(41))).toBe(false)

    // Invalid backgroundImage in theme.
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: 'Bad BG',
          content: validThemeJson({
            light: { pc: { panel: { backgroundImage: '../secret' } } },
          }),
        }),
      400,
      'invalid',
    )
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: 'Bad Custom BG',
          content: validThemeJson({
            light: { pc: { panel: { backgroundImage: 'custom-1234' } } },
          }),
        }),
      400,
      'invalid',
    )

    // Picture hidden as data:image text inside content, name, or description.
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: 'Hidden Image',
          content: validKeyboardJson({
            rows: [[{ label: 'x', value: 'data:image/png;base64,iVBORw0KGgo=' }]],
          }),
        }),
      400,
      'invalid',
    )
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: 'Hidden Upper Image',
          content: validThemeJson({
            meta: { id: 'my.x', author: 'DATA: IMAGE/svg+xml;base64,PHN2Zz4=' },
          }),
        }),
      400,
      'invalid',
    )
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: 'Normal',
          description: 'see data:image/webp;base64,AAAA',
          content: validThemeJson(),
        }),
      400,
      'invalid',
    )
  })

  it('collects up to 4 distinct custom picture ids on themes, rejects > 4, and rejects custom ids on keyboards', () => {
    const id1 = `custom-${'1'.repeat(64)}`
    const id2 = `custom-${'2'.repeat(64)}`
    const id3 = `custom-${'3'.repeat(64)}`
    const id4 = `custom-${'4'.repeat(64)}`
    const id5 = `custom-${'5'.repeat(64)}`

    // 4 distinct ids (with duplicate reused in dark + extra field) -> passes with 4 unique ids.
    const fourIds = validateAndNormalizeMarketUpload({
      kind: 'theme',
      name: '四图主题',
      content: validThemeJson({
        backgroundImage: id1,
        light: {
          pc: { panel: { backgroundImage: id2 } },
          mobile: { keyboard: { backgroundImage: id3 } },
        },
        dark: {
          pc: { panel: { backgroundImage: id4 } },
          mobile: { keyboard: { backgroundImage: id1 } },
        },
      }),
    })
    expect(fourIds.pictureIds).toEqual([id1, id2, id3, id4])

    // 5th distinct id (even outside backgroundImage) -> 400 invalid.
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: '五图主题',
          content: validThemeJson({
            backgroundImage: id1,
            light: {
              pc: { panel: { backgroundImage: id2 } },
              mobile: { keyboard: { backgroundImage: id3 } },
            },
            dark: {
              pc: { panel: { backgroundImage: id4 } },
              extra: { customRef: id5 },
            },
          }),
        }),
      400,
      'invalid',
    )

    // Keyboard carrying custom-... id anywhere -> 400 invalid.
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: '带图键盘',
          content: validKeyboardJson({
            rows: [[{ label: 'a', value: id1 }]],
          }),
        }),
      400,
      'invalid',
    )
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: '带背景图键盘',
          content: validKeyboardJson({
            backgroundImage: id1,
          }),
        }),
      400,
      'invalid',
    )
  })

  it('counts name/description length in Unicode characters after stripping control & direction chars', () => {
    expect(cleanMarketText('\u202A\u200F  hello\r\nworld \u2066')).toBe('helloworld')

    // 64 emoji = 64 Unicode chars (128 UTF-16 code units) -> valid.
    const emoji64 = '😀'.repeat(64)
    const ok = validateAndNormalizeMarketUpload({
      kind: 'theme',
      name: emoji64,
      description: '🚀'.repeat(200),
      content: validThemeJson(),
    })
    expect(ok.name).toBe(emoji64)

    // 65 emoji -> invalid.
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: '😀'.repeat(65),
          content: validThemeJson(),
        }),
      400,
      'invalid',
    )

    // Empty after stripping control/direction/zero-width chars -> invalid.
    for (const blank of [' \u202E\t\n ', '\u200B', '\u200C\u200D\u2060', '\u00AD\uFEFF']) {
      expectMarketError(
        () =>
          validateAndNormalizeMarketUpload({
            kind: 'theme',
            name: blank,
            content: validThemeJson(),
          }),
        400,
        'invalid',
      )
    }
    const uploadedForPatch = validateAndNormalizeMarketUpload({
      kind: 'theme',
      name: '正常名',
      content: validThemeJson(),
    })
    expectMarketError(
      () => validateAndApplyMarketPatch(uploadedForPatch, { name: '\u200B\u00AD\uFEFF' }),
      400,
      'invalid',
    )

    // 201 emoji description -> invalid.
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: 'Valid',
          description: '🚀'.repeat(201),
          content: validThemeJson(),
        }),
      400,
      'invalid',
    )
  })

  it('rejects blocked words in name, description, and inside content strings > 1 char', () => {
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: '傻逼主题',
          content: validThemeJson(),
        }),
      422,
      'text_rejected',
    )
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: '正常名称',
          description: '这是一个混蛋介绍',
          content: validThemeJson(),
        }),
      422,
      'text_rejected',
    )
    // Blocked word hidden inside keyboard content key label / phrase.
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: '正常键盘',
          content: validKeyboardJson({
            rows: [[{ label: '正常', value: '法轮功' }]],
          }),
        }),
      422,
      'text_rejected',
    )
    // Blocked word hidden inside theme content nested object.
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: '正常主题',
          content: validThemeJson({
            common: { font: { family: 'fuck-sans' } },
          }),
        }),
      422,
      'text_rejected',
    )
  })

  it('applies PATCH rewriting metadata and recomputing hash', () => {
    const uploaded = validateAndNormalizeMarketUpload({
      kind: 'theme',
      name: '初代主题',
      description: '旧介绍',
      content: validThemeJson(),
    })

    const patched = validateAndApplyMarketPatch(uploaded, {
      name: '  二代主题\u202E ',
      description: '新介绍',
    })

    expect(patched.name).toBe('二代主题')
    expect(patched.description).toBe('新介绍')
    expect(patched.contentHash).not.toBe(uploaded.contentHash)
    const parsed = JSON.parse(patched.content) as { meta: { name: string; description: string } }
    expect(parsed.meta.name).toBe('二代主题')
    expect(parsed.meta.description).toBe('新介绍')
    expect(patched.contentHash).toBe(
      createHash('sha256').update(patched.content, 'utf8').digest('hex'),
    )

    expectMarketError(
      () => validateAndApplyMarketPatch(uploaded, { name: '傻逼改名' }),
      422,
      'text_rejected',
    )
  })

  it('enforces streaming body size limit even when Content-Length is omitted or forged small', async () => {
    const oversized = JSON.stringify({
      kind: 'theme',
      name: 'Huge',
      content: 'x'.repeat(MARKET_UPLOAD_MAX_REQUEST_BYTES + 1024),
    })

    // No Content-Length header.
    const reqNoHeader = new Request('http://localhost/api/market/items', {
      method: 'POST',
      body: oversized,
    })
    await expect(readLimitedJson(reqNoHeader, MARKET_UPLOAD_MAX_REQUEST_BYTES)).rejects.toThrow(
      RequestBodyTooLargeError,
    )

    // Forged small Content-Length header.
    const reqForgedHeader = new Request('http://localhost/api/market/items', {
      method: 'POST',
      headers: { 'Content-Length': '10' },
      body: oversized,
    })
    await expect(
      readLimitedJson(reqForgedHeader, MARKET_UPLOAD_MAX_REQUEST_BYTES),
    ).rejects.toThrow(RequestBodyTooLargeError)
  })

  it('encodes/decodes cursors and formats opaque author ids & names safely', () => {
    const now = new Date('2026-12-28T09:00:00.123Z')
    const cursor = encodeMarketCursor(now, 'abc123')
    expect(decodeMarketCursor(cursor)).toEqual({ sort: 'newest', publishedAt: now, id: 'abc123' })
    expectMarketError(() => decodeMarketCursor('not-valid-cursor'), 400, 'invalid')

    expect(formatAuthorName(null)).toBe('键友')
    expect(formatAuthorName('   \u202E  ')).toBe('键友')
    expect(formatAuthorName('\u00AD\u200B\u200C\u200D\u2060\uFEFF')).toBe('键友')
    expect(formatAuthorName('小明')).toBe('小明')

    const a1 = deriveAuthorId(42)
    const a2 = deriveAuthorId(42)
    const b = deriveAuthorId(43)
    expect(a1).toBe(a2)
    expect(a1).not.toBe(b)
    expect(a1).not.toContain('42')
  })
})

describe('keyboard variants & App parity', () => {
  const fixturesDir = path.join(__dirname, '__fixtures__', 'builtin-keyboards')
  const fixtureFiles = readdirSync(fixturesDir)
    .filter((file) => file.endsWith('.json'))
    .sort()

  it('accepts all real built-in keyboards exported from feat/keyboard-variants', () => {
    expect(fixtureFiles).toEqual([
      'keytao.bopomofo.json',
      'keytao.japanese.json',
      'keytao.keydo30.json',
      'keytao.keytao26.json',
      'keytao.lssp_3x5.json',
      'keytao.pinyin9.json',
      'keytao.qwerty26.json',
      'keytao.stroke.json',
    ])

    for (const file of fixtureFiles) {
      const raw = readFileSync(path.join(fixturesDir, file), 'utf8').trim()
      const parsed = JSON.parse(raw) as {
        meta: { id: string; name: string; variantName?: string; recommendedSchemas?: string[] }
        variants?: Array<{ id: string; name: string }>
      }

      const uploaded = validateAndNormalizeMarketUpload({
        kind: 'keyboard',
        name: parsed.meta.name,
        description: `内置键盘 ${parsed.meta.id}`,
        content: raw,
      })

      expect(uploaded.kind).toBe('keyboard')
      expect(uploaded.formatVersion).toBe(2)
      const stored = JSON.parse(uploaded.content) as typeof parsed
      expect(stored.meta.id).toBe(parsed.meta.id)
      expect(stored.meta.variantName).toBe(parsed.meta.variantName)
      expect(stored.meta.recommendedSchemas).toEqual(parsed.meta.recommendedSchemas)
      expect(stored.variants).toEqual(parsed.variants)
    }

    // PATCH preserves variants and meta.variantName on a multi-variant built-in keyboard.
    const keytao26Raw = readFileSync(path.join(fixturesDir, 'keytao.keytao26.json'), 'utf8').trim()
    const uploaded = validateAndNormalizeMarketUpload({
      kind: 'keyboard',
      name: '键道6',
      content: keytao26Raw,
    })
    const patched = validateAndApplyMarketPatch(uploaded, {
      name: '键道6 改名',
      description: '含双变体',
    })
    const patchedParsed = JSON.parse(patched.content) as {
      meta: { name: string; variantName?: string }
      variants?: Array<{ id: string }>
    }
    expect(patchedParsed.meta.name).toBe('键道6 改名')
    expect(patchedParsed.meta.variantName).toBe('26 键')
    expect(patchedParsed.variants?.map((v) => v.id)).toEqual(['semicolon'])
  })

  it('accepts keyboards without rows only when they inherit the default layout', () => {
    const upload = (extra: Record<string, unknown>) =>
      validateAndNormalizeMarketUpload({
        kind: 'keyboard',
        name: '旧版 26 键',
        content: JSON.stringify({ version: 2, meta: { id: 'my.qwerty26', name: '旧版 26 键' }, ...extra }),
      })

    expect(JSON.parse(upload({ inheritsDefaultLayers: true }).content).inheritsDefaultLayers).toBe(true)
    for (const extra of [
      {},
      { inheritsDefaultLayers: false },
      { inheritsDefaultLayers: 'true' },
      { inheritsDefaultLayers: true, rows: [] },
      { inheritsDefaultLayers: true, rows: [[]] },
      { inheritsDefaultLayers: true, layers: { custom: null } },
    ]) {
      expect(() => upload(extra)).toThrow(MarketError)
    }
  })

  it('rejects themes carrying variants or keyboard-only metadata fields', () => {
    for (const extra of [
      { variants: [] },
      { variants: [{ id: 'alt', name: '变体' }] },
      { keyboardVariant: 'semicolon' },
      { keyboardLastVariants: { 'keytao.keytao26': 'semicolon' } },
      { ascii_rows: [[{ label: 'a' }]] },
    ]) {
      expectMarketError(
        () =>
          validateAndNormalizeMarketUpload({
            kind: 'theme',
            name: 'Theme With KB Field',
            content: validThemeJson(extra),
          }),
        400,
        'invalid',
      )
    }
  })

  it('strips keyboardVariant and keyboardLastVariants compile metadata on upload', () => {
    const uploaded = validateAndNormalizeMarketUpload({
      kind: 'keyboard',
      name: 'Compiled KB',
      content: validKeyboardJson({
        keyboardId: 'keytao.keytao26',
        keyboardHash: 'abc',
        keyboardName: 'old',
        keyboardVariant: 'semicolon',
        keyboardLastVariants: { 'keytao.keytao26': 'semicolon' },
      }),
    })
    const stored = JSON.parse(uploaded.content) as Record<string, unknown>
    expect(stored.keyboardId).toBeUndefined()
    expect(stored.keyboardHash).toBeUndefined()
    expect(stored.keyboardName).toBeUndefined()
    expect(stored.keyboardVariant).toBeUndefined()
    expect(stored.keyboardLastVariants).toBeUndefined()
  })

  it('validates optional meta.variantName length (1–20 Unicode chars)', () => {
    // Omitted, null, 1 char, and 20 emoji all pass.
    for (const variantName of [undefined, null, '主', '26 键', '😀'.repeat(20)]) {
      const meta: Record<string, unknown> = { id: 'my.vname', name: 'KB' }
      if (variantName !== undefined) meta.variantName = variantName
      const res = validateAndNormalizeMarketUpload({
        kind: 'keyboard',
        name: 'Variant Name OK',
        content: validKeyboardJson({ meta }),
      })
      expect(res.kind).toBe('keyboard')
    }

    // Non-string, empty, blank/invisible-only, and >20 chars are rejected.
    for (const bad of [123, true, [], {}, '', '   ', '\u200B\u202E', '一'.repeat(21), '😀'.repeat(21)]) {
      expectMarketError(
        () =>
          validateAndNormalizeMarketUpload({
            kind: 'keyboard',
            name: 'Bad Variant Name',
            content: validKeyboardJson({
              meta: { id: 'my.vname', name: 'KB', variantName: bad },
            }),
          }),
        400,
        'invalid',
      )
    }
  })

  it('accepts valid variants including 8 variants, object layers, null keyGroup removals, and recommendedSchemas', () => {
    const eightVariants = Array.from({ length: 8 }, (_, idx) => ({
      id: idx === 0 ? 'a' : idx === 1 ? 'a'.repeat(32) : `var_${idx}-ok`,
      name: idx === 0 ? '主' : idx === 1 ? '😀'.repeat(20) : `变体${idx}`,
      ...(idx === 0
        ? {
            recommendedSchemas: ['kagiroi', 'jaroomaji'],
            rows: [[{ label: 'v1', value: 'v1' }]],
            asciiRows: [[{ label: 'a', value: 'a' }]],
            numberRows: [],
            symbolRows: null,
            layers: {
              arrLayer: [[{ label: 'x' }]],
              objLayer: { rows: [[{ label: 'y' }]] },
              emptyObjLayer: { rows: [] },
              removedLayer: null,
            },
            keyGroups: {
              stroke: null,
              accent: { light: { background: '#ffffff' }, dark: { background: '#000000' } },
            },
          }
        : {}),
      ...(idx === 2
        ? {
            recommendedSchemas: Array.from({ length: 128 }, (_, s) => `schema_${s}`),
            rows: null,
            layers: null,
            keyGroups: null,
          }
        : {}),
    }))

    const res = validateAndNormalizeMarketUpload({
      kind: 'keyboard',
      name: 'Multi Variant KB',
      content: validKeyboardJson({
        meta: {
          id: 'my.multi',
          name: 'Multi',
          variantName: '26 键',
          recommendedSchemas: ['rime_ice', 'a'.repeat(64)],
        },
        keyGroups: { stroke: { light: { foreground: '#111111' } } },
        layers: {
          mainObj: { rows: [[{ label: 'm' }]] },
          mainArr: [[{ label: 'n' }]],
        },
        variants: eightVariants,
      }),
    })
    expect(res.kind).toBe('keyboard')

    // Also accepts null and empty variants list, and snake_case row fields on keyboards.
    for (const extra of [
      { variants: null },
      { variants: [] },
      { ascii_rows: [[{ label: 'a' }]], number_rows: [[{ label: '1' }]], symbol_rows: [[{ label: '!' }]] },
      { layers: { extra: { rows: [[{ label: 'k' }]] } } },
    ]) {
      expect(
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: 'Parity KB',
          content: validKeyboardJson(extra),
        }).kind,
      ).toBe('keyboard')
    }
  })

  it('rejects every invalid variants field shape (count, id, name, recommendedSchemas, rows, layers, keyGroups)', () => {
    const expectInvalidKb = (overrides: Record<string, unknown>) =>
      expectMarketError(
        () =>
          validateAndNormalizeMarketUpload({
            kind: 'keyboard',
            name: 'Invalid Variant KB',
            content: validKeyboardJson(overrides),
          }),
        400,
        'invalid',
      )

    // variants not an array
    expectInvalidKb({ variants: {} })
    expectInvalidKb({ variants: 'semicolon' })

    // > 8 variants
    expectInvalidKb({
      variants: Array.from({ length: 9 }, (_, i) => ({ id: `v${i}`, name: `变体${i}` })),
    })

    // variant entry not plain object
    expectInvalidKb({ variants: [null] })
    expectInvalidKb({ variants: [['v1']] })
    expectInvalidKb({ variants: ['v1'] })

    // variant id missing / non-string / empty / >32 chars / bad chars / "main" / duplicate
    expectInvalidKb({ variants: [{ name: '缺少ID' }] })
    expectInvalidKb({ variants: [{ id: 123, name: '数字ID' }] })
    expectInvalidKb({ variants: [{ id: '', name: '空ID' }] })
    expectInvalidKb({ variants: [{ id: 'a'.repeat(33), name: '超长ID' }] })
    expectInvalidKb({ variants: [{ id: 'Romaji', name: '大写ID' }] })
    expectInvalidKb({ variants: [{ id: 'a.b', name: '带点ID' }] })
    expectInvalidKb({ variants: [{ id: 'a#b', name: '带井号ID' }] })
    expectInvalidKb({ variants: [{ id: 'a b', name: '带空格ID' }] })
    expectInvalidKb({ variants: [{ id: 'main', name: '保留main' }] })
    expectInvalidKb({
      variants: [
        { id: 'dup', name: '变体1' },
        { id: 'dup', name: '变体2' },
      ],
    })

    // variant name missing / non-string / empty / invisible-only / >20 chars
    expectInvalidKb({ variants: [{ id: 'v1' }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: null }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: 123 }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: '' }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: '  \u200B\u202E ' }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: '一'.repeat(21) }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: '😀'.repeat(21) }] })

    // variant recommendedSchemas invalid
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', recommendedSchemas: 'kagiroi' }] })
    expectInvalidKb({
      variants: [
        {
          id: 'v1',
          name: 'V',
          recommendedSchemas: Array.from({ length: 129 }, (_, i) => `s${i}`),
        },
      ],
    })
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', recommendedSchemas: [123] }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', recommendedSchemas: [''] }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', recommendedSchemas: ['   '] }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', recommendedSchemas: ['a'.repeat(65)] }] })

    // main meta.recommendedSchemas and top-level recommendedSchemas invalid
    expectInvalidKb({
      meta: { id: 'my.kb', name: 'KB', recommendedSchemas: 'rime_ice' },
    })
    expectInvalidKb({
      meta: { id: 'my.kb', name: 'KB', recommendedSchemas: [''] },
    })
    expectInvalidKb({
      recommendedSchemas: Array.from({ length: 129 }, (_, i) => `s${i}`),
    })

    // variant rows / optional row matrices / layers invalid
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', rows: [] }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', rows: [[]] }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', rows: [[{ value: 'no-label' }]] }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', asciiRows: 'bad' }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', asciiRows: [[]] }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', numberRows: [[{}]] }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', symbolRows: [123] }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', layers: [] }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', layers: { '  ': [[{ label: 'a' }]] } }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', layers: { sym: {} } }] })
    // Only a variant can remove an inherited layer.
    expectInvalidKb({ layers: { sym: null } })
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', layers: { sym: { rows: [[{}]] } } }] })

    // main layers invalid (object without rows, empty name, empty inner row)
    expectInvalidKb({ layers: { sym: {} } })
    expectInvalidKb({ layers: { '': [[{ label: 'a' }]] } })
    expectInvalidKb({ layers: { sym: [[]] } })

    // keyGroups invalid on variant and on main
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', keyGroups: 'oops' }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', keyGroups: [] }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', keyGroups: { stroke: 'bad' } }] })
    expectInvalidKb({ variants: [{ id: 'v1', name: 'V', keyGroups: { stroke: [] } }] })
    expectInvalidKb({ keyGroups: 'oops' })
    expectInvalidKb({ keyGroups: { stroke: null } })
    expectInvalidKb({ keyGroups: { stroke: 'bad' } })
  })

  it('caps combined rows at 200 and combined keys at 2000 across main layout and variants', () => {
    const makeRows = (rowCount: number, keysPerRow = 1) =>
      Array.from({ length: rowCount }, (_, r) =>
        Array.from({ length: keysPerRow }, (_, k) => ({ label: `k${r}_${k}` })),
      )

    // Exactly 200 rows across main (100) + variant (100) passes.
    const ok200Rows = validateAndNormalizeMarketUpload({
      kind: 'keyboard',
      name: '200 Rows OK',
      content: validKeyboardJson({
        rows: makeRows(100, 1),
        variants: [{ id: 'v1', name: '多行', rows: makeRows(100, 1) }],
      }),
    })
    expect(ok200Rows.name).toBe('200 Rows OK')

    // 201 rows across main (100) + variant (101) fails.
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: '201 Rows Variant',
          content: validKeyboardJson({
            rows: makeRows(100, 1),
            variants: [{ id: 'v1', name: '超行', rows: makeRows(101, 1) }],
          }),
        }),
      400,
      'invalid',
    )

    // 201 rows on main alone (via object-form layers) also fails.
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: '201 Rows Main',
          content: validKeyboardJson({
            rows: makeRows(100, 1),
            layers: { extra: { rows: makeRows(101, 1) } },
          }),
        }),
      400,
      'invalid',
    )

    // Exactly 2000 keys across main (1000) + variant rows & object layer (1000) passes.
    const ok2000Keys = validateAndNormalizeMarketUpload({
      kind: 'keyboard',
      name: '2000 Combined Keys',
      content: validKeyboardJson({
        rows: makeRows(10, 100),
        variants: [
          {
            id: 'v1',
            name: '千键',
            rows: makeRows(5, 100),
            layers: { extra: { rows: makeRows(5, 100) } },
          },
        ],
      }),
    })
    expect(ok2000Keys.name).toBe('2000 Combined Keys')

    // 2001 keys across main (1000) + variant (1001) fails.
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: '2001 Combined Keys',
          content: validKeyboardJson({
            rows: makeRows(10, 100),
            variants: [
              {
                id: 'v1',
                name: '超键',
                rows: makeRows(10, 100),
                asciiRows: [[{ label: 'overflow' }]],
              },
            ],
          }),
        }),
      400,
      'invalid',
    )

    // Snake-case rows also count toward the 2000-key limit.
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: '2001 Snake Keys',
          content: validKeyboardJson({
            rows: makeRows(10, 100),
            variants: [{ id: 'v1', name: '蛇形', ascii_rows: makeRows(10, 100), number_rows: [[{ label: 'x' }]] }],
          }),
        }),
      400,
      'invalid',
    )
  })

  it('enforces forbidden names, NFC collisions, data:image, backgroundImage, blocked words, and size inside variants', () => {
    // Forbidden object keys inside variants (raw JSON so __proto__ is an own key).
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const rawJson = `{"version":2,"meta":{"id":"my.proto","name":"KB"},"rows":[[{"label":"a"}]],"variants":[{"id":"v1","name":"V","${key}":{}}]}`
      expectMarketError(
        () =>
          validateAndNormalizeMarketUpload({
            kind: 'keyboard',
            name: 'Forbidden Key In Variant',
            content: rawJson,
          }),
        400,
        'invalid',
      )
    }

    // NFC key collision inside variant keyGroups.
    const nfcRaw =
      '{"version":2,"meta":{"id":"my.nfcvar","name":"KB"},"rows":[[{"label":"a"}]],"variants":[{"id":"v1","name":"V","keyGroups":{"\u00e9":{},"e\u0301":{}}}]}'
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: 'NFC Variant',
          content: nfcRaw,
        }),
      400,
      'invalid',
    )

    // data:image and bad backgroundImage inside variants.
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: 'Image In Variant Row',
          content: validKeyboardJson({
            variants: [
              {
                id: 'v1',
                name: 'V',
                rows: [[{ label: 'a', value: 'data:image/png;base64,iVBORw0KGgo=' }]],
              },
            ],
          }),
        }),
      400,
      'invalid',
    )
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: 'Bad BG In Variant',
          content: validKeyboardJson({
            variants: [{ id: 'v1', name: 'V', backgroundImage: '../secret' }],
          }),
        }),
      400,
      'invalid',
    )

    // Blocked words inside meta.variantName, variant name, variant key value, and variant recommendedSchemas.
    for (const overrides of [
      { meta: { id: 'my.bw1', name: 'KB', variantName: '傻逼主变体' } },
      { variants: [{ id: 'v1', name: '傻逼变体' }] },
      { variants: [{ id: 'v1', name: 'V', rows: [[{ label: 'a', value: '法轮功' }]] }] },
      { variants: [{ id: 'v1', name: 'V', recommendedSchemas: ['fuck_schema'] }] },
    ]) {
      expectMarketError(
        () =>
          validateAndNormalizeMarketUpload({
            kind: 'keyboard',
            name: '正常键盘名',
            content: validKeyboardJson(overrides),
          }),
        422,
        'text_rejected',
      )
    }

    // Oversized content caused by variants (> 256 KiB).
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: 'Huge Variant KB',
          content: validKeyboardJson({
            variants: [
              {
                id: 'v1',
                name: '大变体',
                rows: [[{ label: 'a', value: 'x'.repeat(MARKET_KEYBOARD_MAX_CONTENT_BYTES) }]],
              },
            ],
          }),
        }),
      413,
      'too_large',
    )
  })
})

describe('market sorting, cursors, downloads, likes, and marks (unit)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    mockAuth.getSession.mockReset()
    mockAuth.getSession.mockResolvedValue(null)
    mockRateLimit.consumeRateLimit.mockReset()
    mockRateLimit.consumeRateLimit.mockResolvedValue({ allowed: true, retryAfterMs: 0, count: 1 })
    resetPredictionGuardState()
  })

  it('validates sort values and enforces cursor/sort binding including legacy cursors', () => {
    expect(parseMarketSort(null)).toBe('newest')
    expect(parseMarketSort('')).toBe('newest')
    expect(parseMarketSort('newest')).toBe('newest')
    expect(parseMarketSort('downloads')).toBe('downloads')
    expect(parseMarketSort('likes')).toBe('likes')
    for (const badSort of ['popular', 'NEWEST', 'download', 'like', 'random']) {
      expectMarketError(() => parseMarketSort(badSort), 400, 'invalid')
    }

    const now = new Date('2026-12-30T08:00:00.000Z')
    const newestCursor = encodeMarketCursor(now, 'item_1', 'newest')
    const downloadsCursor = encodeMarketCursor(now, 'item_1', 'downloads', 42)
    const likesCursor = encodeMarketCursor(now, 'item_1', 'likes', 0)
    const legacyCursor = Buffer.from(
      JSON.stringify({ p: now.toISOString(), i: 'item_1' }),
      'utf8',
    ).toString('base64url')

    // Valid roundtrips
    expect(decodeMarketCursor(newestCursor, 'newest')).toEqual({
      sort: 'newest',
      publishedAt: now,
      id: 'item_1',
    })
    expect(decodeMarketCursor(legacyCursor, 'newest')).toEqual({
      sort: 'newest',
      publishedAt: now,
      id: 'item_1',
    })
    expect(decodeMarketCursor(downloadsCursor, 'downloads')).toEqual({
      sort: 'downloads',
      value: 42,
      publishedAt: now,
      id: 'item_1',
    })
    expect(decodeMarketCursor(likesCursor, 'likes')).toEqual({
      sort: 'likes',
      value: 0,
      publishedAt: now,
      id: 'item_1',
    })

    // Cross-sort cursors & legacy cursor on non-newest sorts -> 400 invalid
    expectMarketError(() => decodeMarketCursor(legacyCursor, 'downloads'), 400, 'invalid')
    expectMarketError(() => decodeMarketCursor(legacyCursor, 'likes'), 400, 'invalid')
    expectMarketError(() => decodeMarketCursor(newestCursor, 'downloads'), 400, 'invalid')
    expectMarketError(() => decodeMarketCursor(newestCursor, 'likes'), 400, 'invalid')
    expectMarketError(() => decodeMarketCursor(downloadsCursor, 'newest'), 400, 'invalid')
    expectMarketError(() => decodeMarketCursor(downloadsCursor, 'likes'), 400, 'invalid')
    expectMarketError(() => decodeMarketCursor(likesCursor, 'newest'), 400, 'invalid')
    expectMarketError(() => decodeMarketCursor(likesCursor, 'downloads'), 400, 'invalid')

    // Malformed / negative / overflow / extra-field cursors -> 400 invalid
    const encodeRaw = (payload: unknown) =>
      Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
    // PostgreSQL refuses these values, so they must not reach it.
    for (const forged of [
      { s: 'newest', p: '-271821-04-20T00:00:00.000Z', i: 'abc' },
      { s: 'newest', p: '+010000-01-01T00:00:00.000Z', i: 'abc' },
      { s: 'newest', p: '2026-12-30T00:00:00.000Z', i: 'abc\u0000def' },
    ]) {
      expectMarketError(() => decodeMarketCursor(encodeRaw(forged), 'newest'), 400, 'invalid')
    }
    for (const [bad, sort] of [
      [{ s: 'downloads', v: -1, p: now.toISOString(), i: 'a' }, 'downloads'],
      [{ s: 'downloads', v: 1.5, p: now.toISOString(), i: 'a' }, 'downloads'],
      [{ s: 'downloads', v: 2_147_483_648, p: now.toISOString(), i: 'a' }, 'downloads'],
      [{ s: 'downloads', p: now.toISOString(), i: 'a' }, 'downloads'],
      [{ s: 'likes', v: '3', p: now.toISOString(), i: 'a' }, 'likes'],
      [{ p: now.toISOString(), i: 'a', extra: 1 }, 'newest'],
      [{ s: 'newest', p: now.toISOString(), i: 'a', v: 1 }, 'newest'],
      [{ s: 'unknown', p: now.toISOString(), i: 'a' }, 'newest'],
    ] as const) {
      expectMarketError(() => decodeMarketCursor(encodeRaw(bad), sort), 400, 'invalid')
    }
  })

  it('parses download platforms and derives platform-scoped user and anonymous actor keys', () => {
    for (const platform of ['windows', 'macos', 'linux', 'android', 'ios'] as const) {
      expect(parseMarketDownloadPlatform(platform)).toBe(platform)
    }
    for (const invalid of [null, undefined, '', 'MACOS', 'Windows', 'freebsd', 'macos ', 'web']) {
      expect(parseMarketDownloadPlatform(invalid)).toBeNull()
    }

    expect(userDownloadActorKey(42)).toBe('u:42')
    expect(userDownloadActorKey(42, null)).toBe('u:42')
    expect(userDownloadActorKey(42, 'macos')).toBe('u:42:macos')

    const ip = '203.0.113.42'
    const k1 = deriveAnonymousDownloadActorKey('item_a', ip)
    const k1Repeat = deriveAnonymousDownloadActorKey('item_a', ip, null)
    const k1Mac = deriveAnonymousDownloadActorKey('item_a', ip, 'macos')
    const k1Win = deriveAnonymousDownloadActorKey('item_a', ip, 'windows')
    const k2 = deriveAnonymousDownloadActorKey('item_b', ip)
    const kOtherIp = deriveAnonymousDownloadActorKey('item_a', '203.0.113.43')

    expect(k1.startsWith('a:')).toBe(true)
    expect(k1).toBe(k1Repeat)
    expect(k1Mac).toBe(`${k1}:macos`)
    expect(k1Win).toBe(`${k1}:windows`)
    expect(k1).not.toBe(k2)
    expect(k1).not.toBe(kOtherIp)
    expect(k1).not.toContain(ip)
    expect(k1Mac).not.toContain(ip)
  })

  it('returns downloadCount/likeCount and public cache headers on GET /items with sort & cursor validation', async () => {
    const publishedAt = new Date('2026-12-30T07:00:00.000Z')
    const findManySpy = vi.spyOn(prisma.marketItem, 'findMany').mockResolvedValue([
      {
        id: 'item_top',
        userId: 10,
        kind: 'theme',
        name: '热门主题',
        description: '',
        formatVersion: 3,
        contentHash: 'hash1',
        contentBytes: 120,
        downloadCount: 25,
        likeCount: 7,
        status: 'PUBLISHED',
        note: null,
        createAt: publishedAt,
        publishedAt,
        user: { id: 10, nickname: '作者' },
      } as never,
      {
        id: 'item_second',
        userId: 11,
        kind: 'theme',
        name: '次热主题',
        description: '',
        formatVersion: 3,
        contentHash: 'hash2',
        contentBytes: 100,
        downloadCount: 10,
        likeCount: 3,
        status: 'PUBLISHED',
        note: null,
        createAt: publishedAt,
        publishedAt,
        user: { id: 11, nickname: null },
      } as never,
    ])

    const res = await listItemsRoute(
      new NextRequest('http://localhost/api/market/items?kind=theme&sort=downloads&limit=1'),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('public, max-age=60')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    const body = (await res.json()) as {
      items: Array<{ id: string; downloadCount: number; likeCount: number }>
      nextCursor: string | null
    }
    expect(body.items).toHaveLength(1)
    expect(body.items[0].downloadCount).toBe(25)
    expect(body.items[0].likeCount).toBe(7)
    expect(body.nextCursor).toBeTruthy()
    expect(decodeMarketCursor(body.nextCursor!, 'downloads')).toEqual({
      sort: 'downloads',
      value: 25,
      publishedAt,
      id: 'item_top',
    })
    expect(findManySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ downloadCount: 'desc' }, { publishedAt: 'desc' }, { id: 'desc' }],
      }),
    )

    // Passing downloads cursor to sort=likes -> 400 invalid with private, no-store
    const wrongSortRes = await listItemsRoute(
      new NextRequest(
        `http://localhost/api/market/items?kind=theme&sort=likes&cursor=${encodeURIComponent(body.nextCursor!)}`,
      ),
    )
    expect(wrongSortRes.status).toBe(400)
    expect(wrongSortRes.headers.get('cache-control')).toBe('private, no-store')
    expect((await wrongSortRes.json()).code).toBe('invalid')

    // Invalid sort param -> 400 invalid
    const badSortRes = await listItemsRoute(
      new NextRequest('http://localhost/api/market/items?sort=bogus'),
    )
    expect(badSortRes.status).toBe(400)
    expect((await badSortRes.json()).code).toBe('invalid')
  })

  it('handles POST /download for no-ip, hidden item, own item, 5-row cap, and rate limit with private, no-store', async () => {
    // 1. Anonymous without IP: reads item, writes nothing (no rate limit, no transaction)
    const findUniqueSpy = vi.spyOn(prisma.marketItem, 'findUnique').mockResolvedValueOnce({
      status: 'PUBLISHED',
      downloadCount: 12,
      likeCount: 3,
    } as never)
    const txSpy = vi.spyOn(prisma, '$transaction')

    const noIpRes = await downloadItemRoute(
      new NextRequest('http://localhost/api/market/items/item_1/download', { method: 'POST' }),
      { params: Promise.resolve({ id: 'item_1' }) },
    )
    expect(noIpRes.status).toBe(200)
    expect(noIpRes.headers.get('cache-control')).toBe('private, no-store')
    expect(await noIpRes.json()).toEqual({ downloadCount: 12, likeCount: 3, liked: false })
    expect(findUniqueSpy).toHaveBeenCalledTimes(1)
    expect(mockRateLimit.consumeRateLimit).not.toHaveBeenCalled()
    expect(txSpy).not.toHaveBeenCalled()

    // 2. Anonymous without IP on HIDDEN item -> 404 not_found
    findUniqueSpy.mockResolvedValueOnce({
      status: 'HIDDEN',
      downloadCount: 12,
      likeCount: 3,
    } as never)
    const hiddenNoIpRes = await downloadItemRoute(
      new NextRequest('http://localhost/api/market/items/item_h/download', { method: 'POST' }),
      { params: Promise.resolve({ id: 'item_h' }) },
    )
    expect(hiddenNoIpRes.status).toBe(404)
    expect(hiddenNoIpRes.headers.get('cache-control')).toBe('private, no-store')
    expect((await hiddenNoIpRes.json()).code).toBe('not_found')

    // 3. Rate limit hit (60/h) -> 429 rate_limited + Retry-After
    mockRateLimit.consumeRateLimit.mockResolvedValueOnce({
      allowed: false,
      retryAfterMs: 45_200,
      count: MARKET_DOWNLOAD_RATE_LIMIT + 1,
    })
    const limitedRes = await downloadItemRoute(
      new NextRequest('http://localhost/api/market/items/item_1/download', {
        method: 'POST',
        headers: { 'x-real-ip': '203.0.113.10' },
      }),
      { params: Promise.resolve({ id: 'item_1' }) },
    )
    expect(limitedRes.status).toBe(429)
    expect(limitedRes.headers.get('cache-control')).toBe('private, no-store')
    expect(limitedRes.headers.get('retry-after')).toBe('46')
    expect((await limitedRes.json()).code).toBe('rate_limited')

    // 4. Author's own download counts like any other signed-in user (platform key u:7:macos)
    mockAuth.getSession.mockResolvedValueOnce({ id: 7, name: 'author' })
    const ownQueryRaw = vi
      .fn()
      .mockResolvedValueOnce([
        { id: 'item_own', userId: 7, status: 'PUBLISHED', downloadCount: 5, likeCount: 2 },
      ])
      .mockResolvedValueOnce([]) // takeover found no anonymous row
      .mockResolvedValueOnce([{ actorKey: 'u:7:macos' }]) // insert succeeded
      .mockResolvedValueOnce([{ downloadCount: 6, likeCount: 2 }]) // counter bumped
    const ownFindMany = vi.fn().mockResolvedValueOnce([])
    const fakeTx = {
      $executeRaw: vi.fn(async () => 0),
      $queryRaw: ownQueryRaw,
      marketDownload: { findMany: ownFindMany },
    }
    txSpy.mockImplementationOnce(async (fn: unknown) =>
      (fn as (tx: typeof fakeTx) => Promise<unknown>)(fakeTx),
    )
    const ownRes = await downloadItemRoute(
      new NextRequest('http://localhost/api/market/items/item_own/download?platform=macos', {
        method: 'POST',
        headers: { authorization: 'Bearer tok', 'x-real-ip': '203.0.113.10' },
      }),
      { params: Promise.resolve({ id: 'item_own' }) },
    )
    expect(ownRes.status).toBe(200)
    expect(ownRes.headers.get('cache-control')).toBe('private, no-store')
    expect(await ownRes.json()).toEqual({ downloadCount: 6, likeCount: 2, liked: false })
    expect(ownFindMany).toHaveBeenCalledWith({
      where: { itemId: 'item_own', userId: 7 },
      select: { actorKey: true, likedAt: true },
    })
    expect(ownQueryRaw).toHaveBeenCalledTimes(4)

    // 5. Person already at the 5-row cap: sixth key is not inserted and preserves liked status
    mockAuth.getSession.mockResolvedValueOnce({ id: 8, name: 'u8' })
    const capQueryRaw = vi.fn().mockResolvedValueOnce([
      { id: 'item_cap', userId: 1, status: 'PUBLISHED', downloadCount: 5, likeCount: 1 },
    ])
    const capRows = ['u:8', 'u:8:windows', 'u:8:macos', 'u:8:linux', 'u:8:android'].map(
      (actorKey, idx) => ({
        actorKey,
        likedAt: idx === 0 ? new Date('2026-12-30T00:00:00.000Z') : null,
      }),
    )
    expect(capRows).toHaveLength(MARKET_MAX_DOWNLOADS_PER_USER_ITEM)
    txSpy.mockImplementationOnce(async (fn: unknown) =>
      (fn as (tx: unknown) => Promise<unknown>)({
        $executeRaw: vi.fn(async () => 0),
        $queryRaw: capQueryRaw,
        marketDownload: { findMany: vi.fn().mockResolvedValueOnce(capRows) },
      }),
    )
    const capRes = await downloadItemRoute(
      new NextRequest('http://localhost/api/market/items/item_cap/download?platform=ios', {
        method: 'POST',
        headers: { authorization: 'Bearer tok', 'x-real-ip': '203.0.113.10' },
      }),
      { params: Promise.resolve({ id: 'item_cap' }) },
    )
    expect(capRes.status).toBe(200)
    expect(await capRes.json()).toEqual({ downloadCount: 5, likeCount: 1, liked: true })
    expect(capQueryRaw).toHaveBeenCalledTimes(1)
  })

  it('handles PUT /like for auth, limits, invalid body, hidden item, own item, not_downloaded, and success', async () => {
    const makeLikeReq = (body: unknown, withAuth = true) =>
      new NextRequest('http://localhost/api/market/items/item_1/like', {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          ...(withAuth ? { authorization: 'Bearer tok' } : {}),
        },
        body: JSON.stringify(body),
      })

    // 1. Unauthenticated / banned / deleted (getSession returns null) -> 401 unauthorized
    mockAuth.getSession.mockResolvedValueOnce(null)
    const unauth = await likeItemRoute(makeLikeReq({ liked: true }, false), {
      params: Promise.resolve({ id: 'item_1' }),
    })
    expect(unauth.status).toBe(401)
    expect(unauth.headers.get('cache-control')).toBe('private, no-store')
    expect((await unauth.json()).code).toBe('unauthorized')

    // 2. Rate limit hit (120/h) -> 429 rate_limited + Retry-After
    mockAuth.getSession.mockResolvedValueOnce({ id: 2, name: 'u2' })
    mockRateLimit.consumeRateLimit.mockResolvedValueOnce({
      allowed: false,
      retryAfterMs: 12_100,
      count: MARKET_LIKE_RATE_LIMIT + 1,
    })
    const limited = await likeItemRoute(makeLikeReq({ liked: true }), {
      params: Promise.resolve({ id: 'item_1' }),
    })
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('13')
    expect(limited.headers.get('cache-control')).toBe('private, no-store')
    expect((await limited.json()).code).toBe('rate_limited')

    // 3. Invalid body -> 400 invalid
    for (const badBody of [{}, { liked: 'yes' }, { liked: 1 }, { liked: true, extra: 1 }]) {
      mockAuth.getSession.mockResolvedValueOnce({ id: 2, name: 'u2' })
      const bad = await likeItemRoute(makeLikeReq(badBody), {
        params: Promise.resolve({ id: 'item_1' }),
      })
      expect(bad.status).toBe(400)
      expect((await bad.json()).code).toBe('invalid')
    }

    const txSpy = vi.spyOn(prisma, '$transaction')

    // 4. Hidden item -> 404 not_found
    mockAuth.getSession.mockResolvedValueOnce({ id: 2, name: 'u2' })
    txSpy.mockImplementationOnce(async (fn: unknown) =>
      (fn as (tx: unknown) => Promise<unknown>)({
        $executeRaw: vi.fn(async () => 0),
        $queryRaw: vi.fn().mockResolvedValueOnce([
          { id: 'item_h', userId: 1, status: 'HIDDEN', downloadCount: 1, likeCount: 0 },
        ]),
      }),
    )
    const hidden = await likeItemRoute(makeLikeReq({ liked: true }), {
      params: Promise.resolve({ id: 'item_h' }),
    })
    expect(hidden.status).toBe(404)
    expect(hidden.headers.get('cache-control')).toBe('private, no-store')
    expect((await hidden.json()).code).toBe('not_found')

    // 5. Own item -> 403 own_item
    mockAuth.getSession.mockResolvedValueOnce({ id: 1, name: 'owner' })
    txSpy.mockImplementationOnce(async (fn: unknown) =>
      (fn as (tx: unknown) => Promise<unknown>)({
        $executeRaw: vi.fn(async () => 0),
        $queryRaw: vi.fn().mockResolvedValueOnce([
          { id: 'item_own', userId: 1, status: 'PUBLISHED', downloadCount: 1, likeCount: 0 },
        ]),
      }),
    )
    const own = await likeItemRoute(makeLikeReq({ liked: true }), {
      params: Promise.resolve({ id: 'item_own' }),
    })
    expect(own.status).toBe(403)
    expect(own.headers.get('cache-control')).toBe('private, no-store')
    expect((await own.json()).code).toBe('own_item')

    // 6. Like without download -> 409 not_downloaded
    mockAuth.getSession.mockResolvedValueOnce({ id: 2, name: 'u2' })
    txSpy.mockImplementationOnce(async (fn: unknown) =>
      (fn as (tx: unknown) => Promise<unknown>)({
        $executeRaw: vi.fn(async () => 0),
        $queryRaw: vi.fn().mockResolvedValueOnce([
          { id: 'item_1', userId: 1, status: 'PUBLISHED', downloadCount: 1, likeCount: 0 },
        ]),
        marketDownload: { findMany: vi.fn().mockResolvedValueOnce([]) },
      }),
    )
    const noDl = await likeItemRoute(makeLikeReq({ liked: true }), {
      params: Promise.resolve({ id: 'item_1' }),
    })
    expect(noDl.status).toBe(409)
    expect(noDl.headers.get('cache-control')).toBe('private, no-store')
    expect((await noDl.json()).code).toBe('not_downloaded')

    // 7. Valid like with multiple platform rows -> sets likedAt on oldest row only
    mockAuth.getSession.mockResolvedValueOnce({ id: 2, name: 'u2' })
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([
        { id: 'item_1', userId: 1, status: 'PUBLISHED', downloadCount: 4, likeCount: 1 },
      ])
      .mockResolvedValueOnce([{ downloadCount: 4, likeCount: 2 }])
    const updateDownload = vi.fn().mockResolvedValueOnce({})
    txSpy.mockImplementationOnce(async (fn: unknown) =>
      (fn as (tx: unknown) => Promise<unknown>)({
        $executeRaw: vi.fn(async () => 0),
        $queryRaw: queryRaw,
        marketDownload: {
          findMany: vi.fn().mockResolvedValueOnce([
            { actorKey: 'u:2:macos', likedAt: null },
            { actorKey: 'u:2:windows', likedAt: null },
          ]),
          update: updateDownload,
        },
      }),
    )
    const okLike = await likeItemRoute(makeLikeReq({ liked: true }), {
      params: Promise.resolve({ id: 'item_1' }),
    })
    expect(okLike.status).toBe(200)
    expect(okLike.headers.get('cache-control')).toBe('private, no-store')
    expect(await okLike.json()).toEqual({ downloadCount: 4, likeCount: 2, liked: true })
    expect(updateDownload).toHaveBeenCalledTimes(1)
    expect(updateDownload).toHaveBeenCalledWith({
      where: { itemId_actorKey: { itemId: 'item_1', actorKey: 'u:2:macos' } },
      data: { likedAt: expect.any(Date) },
    })

    // 8. Unlike with multiple rows -> clears likedAt on all rows via updateMany
    mockAuth.getSession.mockResolvedValueOnce({ id: 2, name: 'u2' })
    const unlikeQueryRaw = vi
      .fn()
      .mockResolvedValueOnce([
        { id: 'item_1', userId: 1, status: 'PUBLISHED', downloadCount: 4, likeCount: 2 },
      ])
      .mockResolvedValueOnce([{ downloadCount: 4, likeCount: 1 }])
    const updateManyDownload = vi.fn().mockResolvedValueOnce({ count: 1 })
    txSpy.mockImplementationOnce(async (fn: unknown) =>
      (fn as (tx: unknown) => Promise<unknown>)({
        $executeRaw: vi.fn(async () => 0),
        $queryRaw: unlikeQueryRaw,
        marketDownload: {
          findMany: vi.fn().mockResolvedValueOnce([
            { actorKey: 'u:2:macos', likedAt: new Date('2026-12-30T09:00:00.000Z') },
            { actorKey: 'u:2:windows', likedAt: null },
          ]),
          updateMany: updateManyDownload,
        },
      }),
    )
    const okUnlike = await likeItemRoute(makeLikeReq({ liked: false }), {
      params: Promise.resolve({ id: 'item_1' }),
    })
    expect(okUnlike.status).toBe(200)
    expect(await okUnlike.json()).toEqual({ downloadCount: 4, likeCount: 1, liked: false })
    expect(updateManyDownload).toHaveBeenCalledWith({
      where: { itemId: 'item_1', userId: 2, likedAt: { not: null } },
      data: { likedAt: null },
    })
  })

  it('handles GET /marks auth, grouped query, answer shape, and private, no-store', async () => {
    mockAuth.getSession.mockResolvedValueOnce(null)
    const unauth = await listMarksRoute()
    expect(unauth.status).toBe(401)
    expect(unauth.headers.get('cache-control')).toBe('private, no-store')
    expect((await unauth.json()).code).toBe('unauthorized')

    mockAuth.getSession.mockResolvedValueOnce({ id: 9, name: 'u9' })
    const queryRawSpy = vi.spyOn(prisma, '$queryRaw').mockResolvedValueOnce([
      { id: 'item_b', liked: true },
      { id: 'item_a', liked: false },
    ] as never)
    const res = await listMarksRoute()
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await res.json()).toEqual({
      items: [
        { id: 'item_b', liked: true },
        { id: 'item_a', liked: false },
      ],
    })
    expect(queryRawSpy).toHaveBeenCalledTimes(1)
    const [sqlStrings, ...sqlValues] = queryRawSpy.mock.calls[0]
    const sqlText = Array.isArray(sqlStrings) ? sqlStrings.join(' ') : String(sqlStrings)
    expect(sqlText).toContain('GROUP BY')
    expect(sqlText).toContain('BOOL_OR')
    expect(sqlText).toContain('MAX(')
    expect(sqlValues).toEqual([9, MARKET_MARKS_MAX_ITEMS])
  })
})
