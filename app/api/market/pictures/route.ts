import { NextRequest } from 'next/server'
import { handleMarketRoute, marketJson } from '@/lib/services/market'
import { uploadMarketPicture } from '@/lib/services/marketPictures'

export async function POST(request: NextRequest) {
  return handleMarketRoute(async () => {
    const { picture, created } = await uploadMarketPicture(request)
    return marketJson(
      { picture },
      {
        status: created ? 201 : 200,
        cacheControl: 'private, no-store',
      },
    )
  })
}
