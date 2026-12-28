import { NextRequest } from 'next/server'
import { checkAdminPermission } from '@/lib/adminAuth'
import {
  handleMarketRoute,
  listAdminMarketItems,
  marketJson,
} from '@/lib/services/market'

export async function GET(request: NextRequest) {
  const auth = await checkAdminPermission()
  if (!auth.authorized) return auth.response!

  return handleMarketRoute(async () => {
    const result = await listAdminMarketItems(request.nextUrl.searchParams)
    return marketJson(result, {
      status: 200,
      cacheControl: 'private, no-store',
    })
  })
}
