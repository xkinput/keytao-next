import { NextRequest, NextResponse } from 'next/server'
import {
  fetchAppReleasesCatalog,
  formatLinuxPackageLine,
  parseLinuxPackageQuery,
  resolveLinuxPackage,
} from '@/lib/appReleases'

export const dynamic = 'force-dynamic'

const PLAIN_HEADERS = {
  'Content-Type': 'text/plain; charset=utf-8',
  'Cache-Control': 'no-cache',
} as const

export async function GET(request: NextRequest) {
  const query = parseLinuxPackageQuery(request.nextUrl.searchParams)
  if (!query) {
    return new NextResponse('', { status: 400, headers: PLAIN_HEADERS })
  }

  const catalog = await fetchAppReleasesCatalog()
  if (!catalog) {
    return new NextResponse('', { status: 502, headers: PLAIN_HEADERS })
  }

  const resolved = resolveLinuxPackage(catalog, query)
  if (!resolved) {
    return new NextResponse('', { status: 404, headers: PLAIN_HEADERS })
  }

  return new NextResponse(formatLinuxPackageLine(resolved), {
    status: 200,
    headers: PLAIN_HEADERS,
  })
}
