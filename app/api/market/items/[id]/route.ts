import { NextRequest, NextResponse } from 'next/server'
import {
  deleteOwnMarketItem,
  getMarketItem,
  handleMarketRoute,
  marketJson,
  updateOwnMarketItem,
} from '@/lib/services/market'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handleMarketRoute(async () => {
    const { id } = await params
    const { item, isPrivate } = await getMarketItem(id, request)
    return marketJson(
      { item },
      {
        status: 200,
        cacheControl: isPrivate ? 'private, no-store' : 'public, max-age=60',
        headers: isPrivate ? { Vary: 'Authorization' } : undefined,
      },
    )
  })
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handleMarketRoute(async () => {
    const { id } = await params
    const result = await updateOwnMarketItem(id, request)
    return marketJson(result, {
      status: 200,
      cacheControl: 'private, no-store',
    })
  })
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handleMarketRoute(async () => {
    const { id } = await params
    await deleteOwnMarketItem(id)
    return new NextResponse(null, {
      status: 204,
      headers: {
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  })
}
