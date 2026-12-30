import { describe, expect, it } from 'vitest'
import { MarketError, validateAndNormalizeMarketUpload } from './market'
import {
  MARKET_SCHEME_MAX_INFO_BYTES,
  validateAndCleanSchemeSource,
  validateAndNormalizeSchemeInfo,
  validateAndNormalizeSchemeUpload,
} from './marketScheme'

function sampleSchemeInfo(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    schemas: [
      {
        id: 'wubi86',
        name: '五笔 86',
        version: '3.2',
        authors: ['发明人 王永民', '林间松'],
        description: '经典 86 版五笔方案',
        switches: [
          ['中文', '西文'],
          ['半角', '全角'],
        ],
        pageSize: 5,
        reverseLookup: ['拼音'],
        dependencies: ['pinyin_simp'],
      },
      {
        id: 'wubi_pinyin',
        name: '五笔拼音混输',
      },
    ],
    entryCount: 124000,
    hasScripts: false,
    files: [{ name: 'wubi86.schema.yaml', size: 5120 }],
    fileCount: 9,
    totalBytes: 5242880,
    ...overrides,
  }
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

describe('marketScheme pure validation', () => {
  it('validates and cleans scheme source', () => {
    expect(validateAndCleanSchemeSource('  https://github.com/user/repo\u200B  ')).toBe(
      'https://github.com/user/repo',
    )
    expect(validateAndCleanSchemeSource('原作者：林间松')).toBe('原作者：林间松')

    expectMarketError(() => validateAndCleanSchemeSource(''), 400, 'invalid')
    expectMarketError(() => validateAndCleanSchemeSource(' \u200B\u202E '), 400, 'invalid')
    expectMarketError(() => validateAndCleanSchemeSource('a'.repeat(301)), 400, 'invalid')
    expectMarketError(
      () => validateAndCleanSchemeSource('data:image/png;base64,AAA'),
      400,
      'invalid',
    )
  })

  it('normalizes scheme info JSON and extracts scheme summary', () => {
    const result = validateAndNormalizeSchemeInfo(JSON.stringify(sampleSchemeInfo()))
    expect(result.schemeSummary).toEqual({
      version: '3.2',
      author: '发明人 王永民',
      schemaCount: 2,
      entryCount: 124000,
      hasScripts: false,
    })

    // Optional fields omitted cleanly
    const minimal = validateAndNormalizeSchemeInfo(
      JSON.stringify({
        version: 1,
        schemas: [{ id: 'min_schema' }],
        entryCount: 0,
        hasScripts: true,
        files: [],
        fileCount: 0,
        totalBytes: 0,
      }),
    )
    expect(minimal.schemeSummary).toEqual({
      schemaCount: 1,
      entryCount: 0,
      hasScripts: true,
    })
    expect('version' in minimal.schemeSummary).toBe(false)
    expect('author' in minimal.schemeSummary).toBe(false)
  })

  it('rejects unknown keys, NFC key collisions, deep JSON, and > 64 KiB info', () => {
    expectMarketError(
      () => validateAndNormalizeSchemeInfo(JSON.stringify(sampleSchemeInfo({ extra: 1 }))),
      400,
      'invalid',
    )
    expectMarketError(
      () =>
        validateAndNormalizeSchemeInfo(
          JSON.stringify(
            sampleSchemeInfo({
              schemas: [{ id: 'a', extraField: true }],
            }),
          ),
        ),
      400,
      'invalid',
    )
    expectMarketError(
      () =>
        validateAndNormalizeSchemeInfo(
          JSON.stringify(
            sampleSchemeInfo({
              files: [{ name: 'a.yaml', size: 1, extra: 2 }],
            }),
          ),
        ),
      400,
      'invalid',
    )

    // NFC duplicate keys
    const nfcDup = '{"version":1,"schemas":[{"id":"a","\\u00e9":"1","e\\u0301":"2"}]}'
    expectMarketError(() => validateAndNormalizeSchemeInfo(nfcDup), 400, 'invalid')

    // > 64 KiB
    const huge = JSON.stringify(sampleSchemeInfo()) + ' '.repeat(MARKET_SCHEME_MAX_INFO_BYTES)
    expectMarketError(() => validateAndNormalizeSchemeInfo(huge), 413, 'too_large')
  })

  it('enforces all schema, switch, file, and numeric limits', () => {
    const cases: Array<Record<string, unknown>> = [
      { version: 2 },
      { schemas: [] },
      { schemas: Array.from({ length: 51 }, (_, i) => ({ id: `s${i}` })) },
      { schemas: [{ id: 'bad id with space' }] },
      { schemas: [{ id: 'a'.repeat(65) }] },
      { schemas: [{ id: 'ok', name: 'x'.repeat(101) }] },
      { schemas: [{ id: 'ok', name: '   ' }] },
      { schemas: [{ id: 'ok', version: 'v'.repeat(41) }] },
      { schemas: [{ id: 'ok', authors: Array.from({ length: 21 }, (_, i) => `a${i}`) }] },
      { schemas: [{ id: 'ok', authors: ['a'.repeat(101)] }] },
      { schemas: [{ id: 'ok', description: 'd'.repeat(501) }] },
      {
        schemas: [
          {
            id: 'ok',
            switches: Array.from({ length: 41 }, () => ['开', '关']),
          },
        ],
      },
      { schemas: [{ id: 'ok', switches: [['只有一个状态']] }] },
      { schemas: [{ id: 'ok', switches: [Array.from({ length: 13 }, (_, i) => `s${i}`)] }] },
      { schemas: [{ id: 'ok', switches: [['开', 'x'.repeat(41)]] }] },
      { schemas: [{ id: 'ok', pageSize: 0 }] },
      { schemas: [{ id: 'ok', pageSize: 101 }] },
      { schemas: [{ id: 'ok', reverseLookup: Array.from({ length: 11 }, (_, i) => `r${i}`) }] },
      { schemas: [{ id: 'ok', reverseLookup: ['r'.repeat(41)] }] },
      { schemas: [{ id: 'ok', dependencies: Array.from({ length: 41 }, (_, i) => `d${i}`) }] },
      { schemas: [{ id: 'ok', dependencies: ['bad dep'] }] },
      {
        files: Array.from({ length: 201 }, (_, i) => ({ name: `f${i}.yaml`, size: 1 })),
        fileCount: 201,
      },
      { files: [{ name: 'a.yaml', size: 1 }], fileCount: 0 },
      { fileCount: 10_001 },
      { totalBytes: 512 * 1024 * 1024 + 1 },
      { entryCount: 100_000_001 },
      { entryCount: -1 },
      { hasScripts: 'false' },
    ]

    for (const override of cases) {
      expectMarketError(
        () => validateAndNormalizeSchemeInfo(JSON.stringify(sampleSchemeInfo(override))),
        400,
        'invalid',
      )
    }
  })

  it('validates complete scheme upload and rejects source/packageId on theme/keyboard', () => {
    const valid = validateAndNormalizeSchemeUpload({
      kind: 'scheme',
      name: '五笔 86 大词库',
      description: '补全了常用词',
      source: 'https://github.com/linjiansong/wubi86-plus',
      packageId: 'pkg_abc123',
      content: JSON.stringify(sampleSchemeInfo()),
    })
    expect(valid.kind).toBe('scheme')
    expect(valid.formatVersion).toBe(1)
    expect(valid.source).toBe('https://github.com/linjiansong/wubi86-plus')
    expect(valid.schemeSummary.schemaCount).toBe(2)

    // Missing source -> 400
    expectMarketError(
      () =>
        validateAndNormalizeSchemeUpload({
          kind: 'scheme',
          name: '五笔',
          packageId: 'pkg_abc123',
          content: JSON.stringify(sampleSchemeInfo()),
        }),
      400,
      'invalid',
    )

    // Source rejected on theme
    expectMarketError(
      () =>
        validateAndNormalizeMarketUpload({
          kind: 'theme',
          name: '主题',
          source: 'https://example.com',
          content: JSON.stringify({ version: 3, meta: { id: 'my.theme' } }),
        }),
      400,
      'invalid',
    )

    // Blocked word in source -> 422 text_rejected
    expectMarketError(
      () =>
        validateAndNormalizeSchemeUpload({
          kind: 'scheme',
          name: '正常方案',
          source: 'https://example.com/法轮功',
          packageId: 'pkg_abc123',
          content: JSON.stringify(sampleSchemeInfo()),
        }),
      422,
      'text_rejected',
    )
  })

  it('M6: rejects blocked safety terms across every text field in scheme info', () => {
    const blockedCases: Array<[string, Record<string, unknown>]> = [
      ['schema.id', { schemas: [{ id: 'fuck_you' }] }],
      ['schema.dependencies', { schemas: [{ id: 'ok', dependencies: ['motherfucker'] }] }],
      ['schema.switches single state', { schemas: [{ id: 'ok', switches: [['nigger', 'ok']] }] }],
      ['schema.switches split states', { schemas: [{ id: 'ok', switches: [['傻', '逼']] }] }],
      ['files.name basename', { files: [{ name: 'bitch.schema.yaml', size: 10 }] }],
      ['files.name path part', { files: [{ name: 'lua/asshole/init.lua', size: 10 }] }],
      ['files.name split across path', { files: [{ name: 'lua/fu/ck.lua', size: 10 }] }],
      ['files.name chinese split across path', { files: [{ name: 'a/法/轮/功.yaml', size: 10 }] }],
    ]

    for (const [label, override] of blockedCases) {
      expectMarketError(
        () =>
          validateAndNormalizeSchemeUpload({
            kind: 'scheme',
            name: `正常方案 ${label}`,
            source: 'https://github.com/example/repo',
            packageId: 'pkg_abc123',
            content: JSON.stringify(sampleSchemeInfo(override)),
          }),
        422,
        'text_rejected',
      )
    }
  })
})
