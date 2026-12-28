import {
  handleMarketRoute,
  listOwnMarketItems,
  marketJson,
} from '@/lib/services/market'

export async function GET() {
  return handleMarketRoute(async () => {
    const result = await listOwnMarketItems()
    return marketJson(result, {
      status: 200,
      cacheControl: 'private, no-store',
    })
  })
}
