import { NextRequest } from 'next/server'
import {
  handleMarketRoute,
  listOwnMarketItems,
  marketJson,
} from '@/lib/services/market'

export async function GET(request?: NextRequest) {
  return handleMarketRoute(async () => {
    const result = await listOwnMarketItems(request?.nextUrl.searchParams)
    return marketJson(result, {
      status: 200,
      cacheControl: 'private, no-store',
    })
  })
}
