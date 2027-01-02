import {
  getMarketServerErrorMessage,
  loadMarketItemDetail,
  type MarketDetailData,
} from '@/lib/services/marketBrowse'
import { MarketDetailDialog } from '../../_components/MarketDetailDialog'

export const dynamic = 'force-dynamic'

interface MarketModalItemPageProps {
  params: Promise<{ id: string }>
}

export default async function MarketModalItemPage({ params }: MarketModalItemPageProps) {
  const { id } = await params
  let detail: MarketDetailData | null = null
  let errorMessage: string | null = null

  try {
    detail = await loadMarketItemDetail(id)
  } catch (error) {
    errorMessage = getMarketServerErrorMessage(error)
  }

  return <MarketDetailDialog detail={detail} error={errorMessage} />
}
