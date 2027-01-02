import type { Metadata } from 'next'
import {
  getMarketServerErrorMessage,
  loadMarketPageData,
  type PublicMarketListItem,
} from '@/lib/services/marketBrowse'
import {
  parseMarketKindParam,
  parseMarketQueryParam,
  parseMarketSortParam,
} from '@/lib/marketInstall'
import { MarketBrowseClient } from './_components/MarketBrowseClient'
import { SHARE_IMAGE } from '@/lib/shareImage'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: '在线市场',
  description: '浏览和预览 KeyTao 主题、方案与键盘，一键前往输入法安装。',
  openGraph: {
    title: 'KeyTao 在线市场',
    description: '浏览和预览 KeyTao 主题、方案与键盘，一键前往输入法安装。',
    images: [SHARE_IMAGE],
  },
}

interface MarketPageProps {
  searchParams: Promise<{
    kind?: string | string[]
    sort?: string | string[]
    q?: string | string[]
  }>
}

export default async function MarketPage({ searchParams }: MarketPageProps) {
  const sp = await searchParams
  const kind = parseMarketKindParam(sp.kind)
  const sort = parseMarketSortParam(sp.sort)
  const q = parseMarketQueryParam(sp.q)

  let initialItems: PublicMarketListItem[] = []
  let initialNextCursor: string | null = null
  let initialError: string | null = null

  try {
    const data = await loadMarketPageData({ kind, sort, q })
    initialItems = data.items
    initialNextCursor = data.nextCursor
  } catch (error) {
    initialError = getMarketServerErrorMessage(error)
  }

  return (
    <MarketBrowseClient
      kind={kind}
      sort={sort}
      q={q}
      initialItems={initialItems}
      initialNextCursor={initialNextCursor}
      initialError={initialError}
    />
  )
}
