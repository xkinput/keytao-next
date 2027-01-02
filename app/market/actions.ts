'use server'

import type { MarketSort } from '@/lib/services/market'
import {
  getMarketServerErrorMessage,
  loadMarketPageData,
  type MarketPageData,
} from '@/lib/services/marketBrowse'
import {
  MARKET_CURSOR_MAX_LENGTH,
  parseMarketKindParam,
  parseMarketQueryParam,
  parseMarketSortParam,
  type MarketKind,
} from '@/lib/marketInstall'

export interface LoadMoreMarketItemsResult {
  data?: MarketPageData
  error?: string
}

export async function loadMoreMarketItemsAction(params: {
  kind: MarketKind
  sort: MarketSort
  q: string
  cursor: string
}): Promise<LoadMoreMarketItemsResult> {
  try {
    const kind = parseMarketKindParam(params?.kind)
    const sort = parseMarketSortParam(params?.sort)
    const q = parseMarketQueryParam(params?.q)
    const cursor = typeof params?.cursor === 'string' ? params.cursor.trim() : ''
    if (!cursor || cursor.length > MARKET_CURSOR_MAX_LENGTH) {
      return { error: '加载失败，请重试' }
    }
    const data = await loadMarketPageData({ kind, sort, q, cursor })
    return { data }
  } catch (error) {
    return { error: getMarketServerErrorMessage(error) }
  }
}
