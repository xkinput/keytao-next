import { NextResponse } from 'next/server'
import { fetchAppReleasesSummary } from '@/lib/appReleases'

export const dynamic = 'force-dynamic'

export async function GET() {
  const summary = await fetchAppReleasesSummary()
  if (!summary) {
    return NextResponse.json(
      { error: 'Failed to fetch app release information' },
      { status: 502 }
    )
  }

  return NextResponse.json(summary, {
    headers: {
      'Cache-Control': 'no-cache',
    },
  })
}
