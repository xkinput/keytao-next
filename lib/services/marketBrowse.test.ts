import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MarketError, type PublicMarketItem } from '@/lib/services/market'

const headersMock = vi.fn()
const notFoundMock = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND')
})
const getMarketItemMock = vi.fn()
const getMarketItemContentResponseMock = vi.fn()
const getMarketPreviewIndexMock = vi.fn()

vi.mock('next/headers', () => ({
  headers: () => headersMock(),
}))

vi.mock('next/navigation', () => ({
  notFound: () => notFoundMock(),
}))

vi.mock('@/lib/services/market', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/market')>()
  return {
    ...actual,
    getMarketItem: (...args: unknown[]) => getMarketItemMock(...args),
    getMarketItemContentResponse: (...args: unknown[]) =>
      getMarketItemContentResponseMock(...args),
  }
})

vi.mock('@/lib/services/marketPreviews', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/marketPreviews')>()
  return {
    ...actual,
    getMarketPreviewIndex: (...args: unknown[]) => getMarketPreviewIndexMock(...args),
  }
})

const SAMPLE_SCHEME: PublicMarketItem = {
  id: 'sch_wubi8601',
  kind: 'scheme',
  name: '五笔86',
  description: '经典五笔方案',
  source: 'https://github.com/xkinput/KeyTao',
  formatVersion: 1,
  contentHash: 'a'.repeat(64),
  contentBytes: 1234,
  downloadCount: 42,
  likeCount: 5,
  publishedAt: '2026-12-01T00:00:00.000Z',
  author: { id: 'author_1', name: '作者' },
  scheme: {
    schemaCount: 1,
    entryCount: 1000,
    hasScripts: false,
    version: '1.0',
    author: '作者',
  },
}

beforeEach(() => {
  vi.clearAllMocks()
  headersMock.mockResolvedValue(new Headers({ 'x-real-ip': '203.0.113.10' }))
  getMarketPreviewIndexMock.mockResolvedValue({ version: 1, items: {} })
})

describe('market detail metadata, caching, and error handling (Finding 1)', () => {
  it('never reads scheme content inside generateMetadata', async () => {
    getMarketItemMock.mockResolvedValue({ item: SAMPLE_SCHEME, isPrivate: false })
    getMarketItemContentResponseMock.mockResolvedValue(
      new Response(JSON.stringify({ version: 1, schemas: [] }), { status: 200 }),
    )

    const { generateMetadata } = await import('@/app/market/[id]/page')
    const meta = await generateMetadata({ params: Promise.resolve({ id: SAMPLE_SCHEME.id }) })

    expect(meta.title).toBe(SAMPLE_SCHEME.name)
    expect(getMarketItemMock).toHaveBeenCalledTimes(1)
    expect(getMarketItemContentResponseMock).not.toHaveBeenCalled()
  })

  it('returns title 在线市场 instead of 这个作品已下架 on rate-limit and DB errors', async () => {
    const { generateMetadata } = await import('@/app/market/[id]/page')

    getMarketItemMock.mockRejectedValueOnce(new MarketError('too many requests', 429, 'rate_limited'))
    const rateLimitedMeta = await generateMetadata({
      params: Promise.resolve({ id: SAMPLE_SCHEME.id }),
    })
    expect(rateLimitedMeta.title).toBe('在线市场')

    getMarketItemMock.mockRejectedValueOnce(new Error('database unavailable'))
    const dbErrorMeta = await generateMetadata({
      params: Promise.resolve({ id: SAMPLE_SCHEME.id }),
    })
    expect(dbErrorMeta.title).toBe('在线市场')

    // Real 404 still returns 这个作品已下架
    getMarketItemMock.mockRejectedValueOnce(new MarketError('missing', 404, 'not_found'))
    const missingMeta = await generateMetadata({
      params: Promise.resolve({ id: 'missing_item_1' }),
    })
    expect(missingMeta.title).toBe('这个作品已下架')
  })

  it('tags rate-limit errors with MARKET_RATE_LIMITED digest on detail page and catches errors in modal page', async () => {
    const { default: MarketItemPage } = await import('@/app/market/[id]/page')
    const { default: MarketModalItemPage } = await import('@/app/market/@modal/(.)[id]/page')

    getMarketItemMock.mockRejectedValueOnce(new MarketError('too many requests', 429, 'rate_limited'))
    let thrown: unknown = null
    try {
      await MarketItemPage({ params: Promise.resolve({ id: SAMPLE_SCHEME.id }) })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as { digest?: string }).digest).toBe('MARKET_RATE_LIMITED')

    getMarketItemMock.mockRejectedValueOnce(new MarketError('too many requests', 429, 'rate_limited'))
    const modalEl = await MarketModalItemPage({
      params: Promise.resolve({ id: SAMPLE_SCHEME.id }),
    })
    expect(modalEl.props).toMatchObject({
      detail: null,
      error: '操作过于频繁，请稍后再试',
    })
  })
})
