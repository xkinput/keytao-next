import { NextRequest, NextResponse } from 'next/server'
import {
  handleMarketRoute,
  reportMarketItem,
} from '@/lib/services/market'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handleMarketRoute(async () => {
    const { id } = await params
    await reportMarketItem(id, request)
    return new NextResponse(null, {
      status: 204,
      headers: {
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  })
}
