import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getMarketPreviewIndex,
  parseMarketPreviewIndex,
  resetMarketPreviewsCache,
  resolveMarketItemPreview,
} from './marketPreviews'

const VALID_HASH = '0123456789abcdef'.repeat(4)
const VALID_DIR = '0123456789abcdef-r1'
const OTHER_HASH = 'fedcba9876543210'.repeat(4)

beforeEach(() => {
  resetMarketPreviewsCache()
})

describe('parseMarketPreviewIndex', () => {
  it('accepts valid theme and keyboard entries matching the contract', () => {
    const parsed = parseMarketPreviewIndex({
      version: 1,
      items: {
        theme_item_1: {
          kind: 'theme',
          hash: VALID_HASH,
          dir: VALID_DIR,
          files: {
            card: [720, 592],
            'pc-light': [1240, 251],
            'pc-dark': [1240, 251],
            'phone-light': [780, 416],
            'phone-dark': [780, 416],
          },
        },
        kb_item_01: {
          kind: 'keyboard',
          hash: OTHER_HASH,
          dir: 'fedcba9876543210-r42',
          files: {
            card: [720, 466],
            'letters-light': [780, 416],
            'letters-dark': [780, 416],
            'numbers-light': [780, 416],
          },
        },
      },
    })

    expect(Object.keys(parsed.items)).toEqual(['theme_item_1', 'kb_item_01'])
    expect(parsed.items.theme_item_1.files.card).toEqual([720, 592])
    expect(parsed.items.kb_item_01.files['numbers-light']).toEqual([780, 416])
  })

  it('rejects bad item IDs, wrong kinds, mismatched hash/dir, bad renderer numbers, and bad file names', () => {
    const parsed = parseMarketPreviewIndex({
      version: 1,
      items: {
        short7: {
          kind: 'theme',
          hash: VALID_HASH,
          dir: VALID_DIR,
          files: { card: [720, 592] },
        },
        ['a'.repeat(65)]: {
          kind: 'theme',
          hash: VALID_HASH,
          dir: VALID_DIR,
          files: { card: [720, 592] },
        },
        'bad/id/1234': {
          kind: 'theme',
          hash: VALID_HASH,
          dir: VALID_DIR,
          files: { card: [720, 592] },
        },
        scheme_item_1: {
          kind: 'scheme',
          hash: VALID_HASH,
          dir: VALID_DIR,
          files: { card: [720, 592] },
        },
        bad_hash_1234: {
          kind: 'theme',
          hash: 'not-64-hex',
          dir: VALID_DIR,
          files: { card: [720, 592] },
        },
        dir_mismatch_1: {
          kind: 'theme',
          hash: VALID_HASH,
          dir: 'fedcba9876543210-r1',
          files: { card: [720, 592] },
        },
        renderer_zero: {
          kind: 'theme',
          hash: VALID_HASH,
          dir: '0123456789abcdef-r0',
          files: { card: [720, 592] },
        },
        renderer_1000: {
          kind: 'theme',
          hash: VALID_HASH,
          dir: '0123456789abcdef-r1000',
          files: { card: [720, 592] },
        },
        wrong_file_for_kind: {
          kind: 'theme',
          hash: VALID_HASH,
          dir: VALID_DIR,
          files: { 'letters-light': [780, 416] },
        },
        valid_partial_1: {
          kind: 'theme',
          hash: VALID_HASH,
          dir: VALID_DIR,
          files: {
            card: [720, 592],
            'evil.svg': [100, 100],
            'pc-light': [-1, 200],
            'pc-dark': [1240.5, 251],
            'phone-light': [0, 416],
            'phone-dark': [99999, 416],
          },
        },
      },
    })

    expect(Object.keys(parsed.items)).toEqual(['valid_partial_1'])
    expect(parsed.items.valid_partial_1.files).toEqual({
      card: [720, 592],
    })
  })

  it('returns an empty index when root version or structure is invalid', () => {
    expect(parseMarketPreviewIndex(null).items).toEqual({})
    expect(parseMarketPreviewIndex({ version: 2, items: {} }).items).toEqual({})
    expect(parseMarketPreviewIndex({ version: 1, items: [] }).items).toEqual({})
  })
})

describe('resolveMarketItemPreview', () => {
  it('returns URLs only when hash and kind match the item', () => {
    const index = parseMarketPreviewIndex({
      version: 1,
      items: {
        theme_item_1: {
          kind: 'theme',
          hash: VALID_HASH,
          dir: VALID_DIR,
          files: {
            card: [720, 592],
            'pc-light': [1240, 251],
          },
        },
      },
    })

    const matched = resolveMarketItemPreview(
      { id: 'theme_item_1', kind: 'theme', contentHash: VALID_HASH },
      index,
      'https://dl.keytao.rea.ink',
    )
    expect(matched).toEqual({
      files: {
        card: {
          url: `https://dl.keytao.rea.ink/market/previews/theme_item_1/${VALID_DIR}/card.webp`,
          width: 720,
          height: 592,
        },
        'pc-light': {
          url: `https://dl.keytao.rea.ink/market/previews/theme_item_1/${VALID_DIR}/pc-light.webp`,
          width: 1240,
          height: 251,
        },
      },
    })

    // Wrong hash
    expect(
      resolveMarketItemPreview(
        { id: 'theme_item_1', kind: 'theme', contentHash: OTHER_HASH },
        index,
        'https://dl.keytao.rea.ink',
      ),
    ).toBeNull()

    // Wrong kind
    expect(
      resolveMarketItemPreview(
        { id: 'theme_item_1', kind: 'keyboard', contentHash: VALID_HASH },
        index,
        'https://dl.keytao.rea.ink',
      ),
    ).toBeNull()

    // Scheme never gets pictures
    expect(
      resolveMarketItemPreview(
        { id: 'theme_item_1', kind: 'scheme', contentHash: VALID_HASH },
        index,
        'https://dl.keytao.rea.ink',
      ),
    ).toBeNull()
  })
})

describe('getMarketPreviewIndex', () => {
  it('fetches at most once per 60 s and deduplicates concurrent calls', async () => {
    let clock = 10_000
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          version: 1,
          items: {
            theme_item_1: {
              kind: 'theme',
              hash: VALID_HASH,
              dir: VALID_DIR,
              files: { card: [720, 592] },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const [a, b] = await Promise.all([
      getMarketPreviewIndex({
        baseUrl: 'https://cdn.example',
        fetchImpl: fetchMock,
        now: () => clock,
      }),
      getMarketPreviewIndex({
        baseUrl: 'https://cdn.example',
        fetchImpl: fetchMock,
        now: () => clock,
      }),
    ])

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(a.items.theme_item_1.files.card).toEqual([720, 592])
    expect(b.items.theme_item_1.files.card).toEqual([720, 592])

    // Still within 60 s
    clock += 59_999
    await getMarketPreviewIndex({
      baseUrl: 'https://cdn.example',
      fetchImpl: fetchMock,
      now: () => clock,
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // After 60 s
    clock += 1
    await getMarketPreviewIndex({
      baseUrl: 'https://cdn.example',
      fetchImpl: fetchMock,
      now: () => clock,
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('rejects oversized index responses (both Content-Length and streamed body)', async () => {
    const hugeBody = JSON.stringify({
      version: 1,
      items: {
        theme_item_1: {
          kind: 'theme',
          hash: VALID_HASH,
          dir: VALID_DIR,
          files: { card: [720, 592] },
        },
      },
      pad: 'x'.repeat(2048),
    })

    const fetchHeaderHuge = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(hugeBody, {
        status: 200,
        headers: { 'Content-Length': '50000' },
      }),
    )
    const res1 = await getMarketPreviewIndex({
      baseUrl: 'https://cdn1.example',
      fetchImpl: fetchHeaderHuge,
      maxBytes: 512,
    })
    expect(res1.items).toEqual({})

    // Stream without Content-Length header
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder()
        controller.enqueue(encoder.encode(hugeBody.slice(0, 300)))
        controller.enqueue(encoder.encode(hugeBody.slice(300)))
        controller.close()
      },
    })
    const fetchStreamHuge = vi.fn<typeof fetch>().mockResolvedValue(new Response(stream, { status: 200 }))
    const res2 = await getMarketPreviewIndex({
      baseUrl: 'https://cdn2.example',
      fetchImpl: fetchStreamHuge,
      maxBytes: 512,
    })
    expect(res2.items).toEqual({})
  })

  it('aborts and returns an empty index on timeout without throwing', async () => {
    const fetchSlow = vi.fn<typeof fetch>().mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        }),
    )

    const result = await getMarketPreviewIndex({
      baseUrl: 'https://slow-cdn.example',
      fetchImpl: fetchSlow,
      timeoutMs: 30,
    })

    expect(result.items).toEqual({})
    expect(fetchSlow).toHaveBeenCalledTimes(1)
  })

  it('cancels response.body on non-OK status and oversized Content-Length (Finding 7)', async () => {
    const cancelNotOk = vi.fn().mockResolvedValue(undefined)
    const streamNotOk = new ReadableStream<Uint8Array>({
      cancel: cancelNotOk,
    })
    const fetchNotOk = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(streamNotOk, { status: 503 }),
    )

    await getMarketPreviewIndex({
      baseUrl: 'https://cancel-notok.example',
      fetchImpl: fetchNotOk,
    })
    expect(cancelNotOk).toHaveBeenCalledTimes(1)

    const cancelHuge = vi.fn().mockResolvedValue(undefined)
    const streamHuge = new ReadableStream<Uint8Array>({
      cancel: cancelHuge,
    })
    const fetchHuge = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(streamHuge, {
        status: 200,
        headers: { 'Content-Length': '999999' },
      }),
    )

    await getMarketPreviewIndex({
      baseUrl: 'https://cancel-huge.example',
      fetchImpl: fetchHuge,
      maxBytes: 512,
    })
    expect(cancelHuge).toHaveBeenCalledTimes(1)
  })

  it('keeps the last good preview index when a refresh fails and retries after 60 s (Finding 7)', async () => {
    let clock = 10_000
    const goodPayload = JSON.stringify({
      version: 1,
      items: {
        theme_item_1: {
          kind: 'theme',
          hash: VALID_HASH,
          dir: VALID_DIR,
          files: { card: [720, 592] },
        },
      },
    })

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(goodPayload, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(new Response('upstream down', { status: 502 }))
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            version: 1,
            items: {
              theme_item_2: {
                kind: 'theme',
                hash: OTHER_HASH,
                dir: 'fedcba9876543210-r2',
                files: { card: [720, 592] },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )

    const first = await getMarketPreviewIndex({
      baseUrl: 'https://keep-good.example',
      fetchImpl: fetchMock,
      now: () => clock,
    })
    expect(Object.keys(first.items)).toEqual(['theme_item_1'])

    // After 60 s, 502 failure must keep theme_item_1
    clock += 60_000
    const after502 = await getMarketPreviewIndex({
      baseUrl: 'https://keep-good.example',
      fetchImpl: fetchMock,
      now: () => clock,
    })
    expect(Object.keys(after502.items)).toEqual(['theme_item_1'])
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // Still within 60 s of the failed attempt: does not re-fetch
    clock += 30_000
    const withinCooldown = await getMarketPreviewIndex({
      baseUrl: 'https://keep-good.example',
      fetchImpl: fetchMock,
      now: () => clock,
    })
    expect(Object.keys(withinCooldown.items)).toEqual(['theme_item_1'])
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // After another 30 s (60 s total since 502), network error still keeps theme_item_1
    clock += 30_000
    const afterNetErr = await getMarketPreviewIndex({
      baseUrl: 'https://keep-good.example',
      fetchImpl: fetchMock,
      now: () => clock,
    })
    expect(Object.keys(afterNetErr.items)).toEqual(['theme_item_1'])
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // After another 60 s, recovery updates to theme_item_2
    clock += 60_000
    const recovered = await getMarketPreviewIndex({
      baseUrl: 'https://keep-good.example',
      fetchImpl: fetchMock,
      now: () => clock,
    })
    expect(Object.keys(recovered.items)).toEqual(['theme_item_2'])
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })
})
