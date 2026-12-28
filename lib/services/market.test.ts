import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  cleanMarketText,
  decodeMarketCursor,
  deriveAuthorId,
  encodeMarketCursor,
  formatAuthorName,
  isValidBackgroundImageId,
  MARKET_KEYBOARD_MAX_CONTENT_BYTES,
  MARKET_THEME_MAX_CONTENT_BYTES,
  MARKET_UPLOAD_MAX_REQUEST_BYTES,
  MarketError,
  reportMarketItem,
  validateAndApplyMarketPatch,
  validateAndNormalizeMarketUpload,
} from '@/lib/services/market'
import { readLimitedJson, RequestBodyTooLargeError } from '@/lib/limitedJsonBody'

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

  it('enforces JSON nesting depth <= 8 (matching App source.rs)', () => {
    const buildNestedTheme = (levels: number) => {
      let node: Record<string, unknown> = { leaf: 'ok' }
      // Root is level 1; wrapping (levels - 2) times plus root gives exact container depth.
      for (let i = 0; i < levels - 2; i++) {
        node = { n: node }
      }
      return JSON.stringify({ version: 3, meta: { id: 'my.depth' }, deep: node })
    }

    // Depth 8 passes.
    const ok = validateAndNormalizeMarketUpload({
      kind: 'theme',
      name: 'Depth 8',
      content: buildNestedTheme(8),
    })
    expect(ok.name).toBe('Depth 8')

    // Depth 9 fails.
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

    // Keyboard depth 9 also fails.
    let deepKb: Record<string, unknown> = { leaf: 'ok' }
    for (let i = 0; i < 7; i++) deepKb = { n: deepKb }
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'keyboard',
          name: 'Deep KB',
          content: validKeyboardJson({ deep: deepKb }),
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
    expect(decodeMarketCursor(cursor)).toEqual({ publishedAt: now, id: 'abc123' })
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
