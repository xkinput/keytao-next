import { NextRequest } from 'next/server'
import {
  handleMarketRoute,
  marketJson,
  setMarketItemLike,
} from '@/lib/services/market'

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handleMarketRoute(async () => {
    const { id } = await params
    const result = await setMarketItemLike(id, request)
    return marketJson(result, {
      status: 200,
      cacheControl: 'private, no-store',
    })
  })
}
