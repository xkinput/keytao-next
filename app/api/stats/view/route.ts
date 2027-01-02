import { NextResponse } from 'next/server'
import { readLimitedJson } from '@/lib/limitedJsonBody'
import { checkRateLimit } from '@/lib/rateLimit'
import { extractClientIp } from '@/lib/services/aiPredictGuard'
import {
  isBotUserAgent,
  isSameOriginRequest,
  normalizeTrackedPath,
  recordPageView,
} from '@/lib/services/usageStats'

const MAX_VIEW_BODY_BYTES = 512
const MAX_VIEWS_PER_SECOND_PER_IP = 5

function noContent(): NextResponse {
  return new NextResponse(null, {
    status: 204,
    headers: { 'Cache-Control': 'no-store' },
  })
}

export async function POST(request: Request) {
  try {
    if (!isSameOriginRequest(request)) {
      return noContent()
    }

    const userAgent = request.headers.get('user-agent') ?? ''
    if (isBotUserAgent(userAgent)) {
      return noContent()
    }

    const ip = extractClientIp(request)
    const rateLimitKey = `stats:view:${ip || 'anon'}`
    if (!checkRateLimit(rateLimitKey, MAX_VIEWS_PER_SECOND_PER_IP).allowed) {
      return noContent()
    }

    const body = await readLimitedJson(request, MAX_VIEW_BODY_BYTES)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return noContent()
    }

    const route = normalizeTrackedPath((body as { path?: unknown }).path)
    if (!route) {
      return noContent()
    }

    await recordPageView({ route, ip, userAgent })
  } catch {
    // Always answer 204 and never log IP addresses or disrupt page navigation.
  }

  return noContent()
}
