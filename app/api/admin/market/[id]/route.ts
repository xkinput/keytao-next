import { NextRequest } from 'next/server'
import { checkAdminPermission } from '@/lib/adminAuth'
import {
  handleMarketRoute,
  marketJson,
  moderateAdminMarketItem,
} from '@/lib/services/market'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await checkAdminPermission()
  if (!auth.authorized) return auth.response!

  return handleMarketRoute(async () => {
    const { id } = await params
    const result = await moderateAdminMarketItem(id, request)
    return marketJson(result, {
      status: 200,
      cacheControl: 'private, no-store',
    })
  })
}
