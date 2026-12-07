import { NextRequest, NextResponse } from 'next/server'
import { ReauthRequiredError, verifyToken, signToken } from '@/lib/auth'
import { AUTH_SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/authErrorMessage'
import { summarizeServerError } from '@/lib/serverErrorLog'
import { prisma } from '@/lib/prisma'
import { checkRateLimit } from '@/lib/rateLimit'

function clientKey(request: NextRequest) {
  const forwardedFor = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return forwardedFor || request.headers.get('x-real-ip')?.trim() || 'unknown'
}

export async function POST(request: NextRequest) {
  try {
    const { allowed, retryAfterMs } = checkRateLimit(`auth:refresh:${clientKey(request)}`)
    if (!allowed) {
      return NextResponse.json(
        { error: '请求过于频繁', retryAfterMs },
        {
          status: 429,
          headers: { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) },
        }
      )
    }

    const authHeader = request.headers.get('authorization')
    if (!authHeader?.startsWith('Bearer ')) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const token = authHeader.substring(7)
    if (token.length > 4096) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const payload = await verifyToken(token, { reportReauthRequired: true })
    if (!payload) {
      return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401 })
    }

    const user = await prisma.user.findUnique({
      where: { id: payload.id },
      select: { id: true, name: true, status: true, tokenVersion: true },
    })

    if (!user || user.status !== 'ENABLE' || user.tokenVersion !== payload.tv) {
      return NextResponse.json({ error: '账号不可用' }, { status: 401 })
    }

    // Legacy tokens get a one-time grace window starting at their first refresh.
    const newToken = await signToken({
      id: user.id,
      name: user.name ?? payload.name,
      tv: user.tokenVersion,
      auth_time: payload.auth_time,
    }, payload.jti)
    return NextResponse.json({ token: newToken })
  } catch (err) {
    if (err instanceof ReauthRequiredError) {
      return NextResponse.json({ error: 'reauth_required' }, { status: 401 })
    }
    console.error('Refresh token error:', { route: '/api/auth/refresh', error: summarizeServerError(err) })
    return NextResponse.json({ error: AUTH_SERVICE_UNAVAILABLE_MESSAGE }, { status: 503 })
  }
}
