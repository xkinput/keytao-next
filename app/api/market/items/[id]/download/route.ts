import { NextRequest } from 'next/server'
import {
  handleMarketRoute,
  marketJson,
  recordMarketDownload,
} from '@/lib/services/market'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handleMarketRoute(async () => {
    const { id } = await params
    const result = await recordMarketDownload(
      id,
      request,
      request.nextUrl.searchParams.get('platform'),
    )
    return marketJson(result, {
      status: 200,
      cacheControl: 'private, no-store',
    })
  })
}
