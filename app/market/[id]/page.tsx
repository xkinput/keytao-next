import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { loadMarketItemBase, loadMarketItemDetail } from '@/lib/services/marketBrowse'
import { MARKET_KIND_LABELS } from '@/lib/marketInstall'
import { MarketDetailView } from '../_components/MarketDetailView'

export const dynamic = 'force-dynamic'

interface MarketItemPageProps {
  params: Promise<{ id: string }>
}

export async function generateMetadata({ params }: MarketItemPageProps): Promise<Metadata> {
  const { id } = await params
  let base = null
  try {
    base = await loadMarketItemBase(id)
  } catch {
    return {
      title: '在线市场',
    }
  }

  if (!base) {
    return {
      title: '这个作品已下架',
    }
  }

  const { item, preview } = base
  const kindLabel = MARKET_KIND_LABELS[item.kind]
  const description =
    item.description.trim() || `${item.name} · ${item.author.name} 分享的 KeyTao ${kindLabel}`
  const card = preview?.files.card

  return {
    title: item.name,
    description,
    openGraph: {
      type: 'website',
      title: item.name,
      description,
      ...(card
        ? {
            images: [
              {
                url: card.url,
                width: card.width,
                height: card.height,
                alt: `${item.name} 预览`,
              },
            ],
          }
        : {}),
    },
    twitter: {
      card: card ? 'summary_large_image' : 'summary',
      title: item.name,
      description,
      ...(card ? { images: [card.url] } : {}),
    },
  }
}

export default async function MarketItemPage({ params }: MarketItemPageProps) {
  const { id } = await params
  const detail = await loadMarketItemDetail(id)
  if (!detail) {
    notFound()
  }

  return (
    <main className="min-h-dvh pb-16 pt-6 sm:pt-8">
      <div className="app-container max-w-[700px]">
        <div className="surface-panel rounded-2xl p-4 sm:p-6">
          <MarketDetailView
            item={detail.item}
            preview={detail.preview}
            schemeInfo={detail.schemeInfo}
          />
        </div>
      </div>
    </main>
  )
}
