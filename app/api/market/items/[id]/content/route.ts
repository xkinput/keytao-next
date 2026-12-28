import { NextRequest } from 'next/server'
import {
  getMarketItemContentResponse,
  handleMarketRoute,
} from '@/lib/services/market'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handleMarketRoute(async () => {
    const { id } = await params
    return await getMarketItemContentResponse(id, request)
  })
}
