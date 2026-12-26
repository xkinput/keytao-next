import { NextResponse } from 'next/server'
import { fetchAppReleasesSummary } from '@/lib/appReleases'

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
      'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
    },
  })
}
