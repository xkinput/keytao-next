import { beforeEach, describe, expect, it, vi } from 'vitest'

const loadMarketPageDataMock = vi.fn()

vi.mock('@/lib/services/marketBrowse', () => ({
  loadMarketPageData: (...args: unknown[]) => loadMarketPageDataMock(...args),
}))

beforeEach(() => {
  vi.clearAllMocks()
})

describe('loadMoreMarketItemsAction (Finding 5)', () => {
  it('rejects oversized cursors (> 512 chars) before calling loadMarketPageData', async () => {
    const { loadMoreMarketItemsAction } = await import('./actions')

    const result = await loadMoreMarketItemsAction({
      kind: 'theme',
      sort: 'downloads',
      q: '',
      cursor: 'a'.repeat(513),
    })

    expect(result.error).toBe('加载失败，请重试')
    expect(loadMarketPageDataMock).not.toHaveBeenCalled()
  })
})
