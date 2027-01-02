import { cache } from 'react'
import { headers } from 'next/headers'
import {
  getMarketItem,
  getMarketItemContentResponse,
  listPublicMarketItems,
  MarketError,
  type MarketSort,
  type PublicMarketItem,
} from '@/lib/services/market'
import {
  getMarketPreviewIndex,
  resolveMarketItemPreview,
  type ResolvedMarketPreview,
} from '@/lib/services/marketPreviews'
import type { MarketSchemeInfo } from '@/lib/services/marketScheme'
import {
  MARKET_RATE_LIMITED_DIGEST,
  MARKET_RATE_LIMITED_MESSAGE,
  MARKET_UNAVAILABLE_MESSAGE,
  type MarketKind,
} from '@/lib/marketInstall'

export interface PublicMarketListItem extends PublicMarketItem {
  preview: ResolvedMarketPreview | null
}

export interface MarketPageData {
  items: PublicMarketListItem[]
  nextCursor: string | null
}

export interface MarketItemBaseData {
  item: PublicMarketItem
  preview: ResolvedMarketPreview | null
}

export interface MarketDetailData extends MarketItemBaseData {
  schemeInfo: MarketSchemeInfo | null
}

export function getMarketServerErrorMessage(error: unknown): string {
  if (error instanceof MarketError && error.code === 'rate_limited') {
    return MARKET_RATE_LIMITED_MESSAGE
  }
  return MARKET_UNAVAILABLE_MESSAGE
}

const FORWARDED_IP_HEADERS = ['x-forwarded-for', 'x-real-ip', 'cf-connecting-ip'] as const

async function buildPublicServerRequest(pathname: string): Promise<Request> {
  const incoming = await headers()
  const forwarded = new Headers()
  for (const name of FORWARDED_IP_HEADERS) {
    const value = incoming.get(name)
    if (value) forwarded.set(name, value)
  }
  return new Request(`http://localhost${pathname}`, { headers: forwarded })
}

function parseSchemeInfoSafe(raw: unknown): MarketSchemeInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (record.version !== 1 || !Array.isArray(record.schemas)) return null
  return record as unknown as MarketSchemeInfo
}

export async function loadMarketPageData(params: {
  kind: MarketKind
  sort: MarketSort
  q: string
  cursor?: string | null
}): Promise<MarketPageData> {
  const sp = new URLSearchParams()
  sp.set('kind', params.kind)
  sp.set('sort', params.sort)
  const trimmedQ = params.q.trim()
  if (trimmedQ) sp.set('q', trimmedQ)
  if (params.cursor) sp.set('cursor', params.cursor)

  const req = await buildPublicServerRequest('/market')
  const [listResult, previewIndex] = await Promise.all([
    listPublicMarketItems(sp, req),
    getMarketPreviewIndex(),
  ])

  const items: PublicMarketListItem[] = listResult.items.map((item) => ({
    ...item,
    preview: resolveMarketItemPreview(item, previewIndex),
  }))

  return {
    items,
    nextCursor: listResult.nextCursor,
  }
}

export const loadMarketItemBase = cache(
  async (id: string): Promise<MarketItemBaseData | null> => {
    const req = await buildPublicServerRequest(`/market/${encodeURIComponent(id)}`)

    let item: PublicMarketItem
    let previewIndex: Awaited<ReturnType<typeof getMarketPreviewIndex>>
    try {
      const [result, index] = await Promise.all([
        getMarketItem(id, req),
        getMarketPreviewIndex(),
      ])
      if (result.isPrivate) {
        return null
      }
      item = result.item
      previewIndex = index
    } catch (error) {
      if (
        error instanceof MarketError &&
        (error.code === 'not_found' || error.code === 'invalid')
      ) {
        return null
      }
      if (error instanceof MarketError && error.code === 'rate_limited') {
        ;(error as Error & { digest?: string }).digest = MARKET_RATE_LIMITED_DIGEST
      }
      throw error
    }

    const preview = resolveMarketItemPreview(item, previewIndex)
    return { item, preview }
  },
)

export const loadMarketItemDetail = cache(
  async (id: string): Promise<MarketDetailData | null> => {
    const base = await loadMarketItemBase(id)
    if (!base) {
      return null
    }

    let schemeInfo: MarketSchemeInfo | null = null
    if (base.item.kind === 'scheme') {
      try {
        const req = await buildPublicServerRequest(`/market/${encodeURIComponent(id)}`)
        const contentRes = await getMarketItemContentResponse(id, req)
        if (contentRes.ok) {
          const raw: unknown = await contentRes.json()
          schemeInfo = parseSchemeInfoSafe(raw)
        }
      } catch {
        schemeInfo = null
      }
    }

    return {
      ...base,
      schemeInfo,
    }
  },
)
