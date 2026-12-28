import { NextRequest } from 'next/server'
import {
  createMarketItem,
  handleMarketRoute,
  listPublicMarketItems,
  marketJson,
} from '@/lib/services/market'

export async function GET(request: NextRequest) {
  return handleMarketRoute(async () => {
    const result = await listPublicMarketItems(request.nextUrl.searchParams, request)
    return marketJson(result, {
      status: 200,
      cacheControl: 'public, max-age=60',
    })
  })
}

export async function POST(request: NextRequest) {
  return handleMarketRoute(async () => {
    const { item, created } = await createMarketItem(request)
    return marketJson(
      { item },
      {
        status: created ? 201 : 200,
        cacheControl: 'private, no-store',
      },
    )
  })
}
