import { NextRequest } from 'next/server'
import { handleMarketRoute, marketJson } from '@/lib/services/market'
import { createMarketPackage } from '@/lib/services/marketScheme'

export async function POST(request: NextRequest) {
  return handleMarketRoute(async () => {
    const result = await createMarketPackage(request)
    return marketJson(result, {
      status: 201,
      cacheControl: 'private, no-store',
    })
  })
}
