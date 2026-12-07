import bcrypt from 'bcrypt'
import { NextRequest, NextResponse } from 'next/server'
import { AuthInfrastructureError, getSession } from '@/lib/auth'
import { AUTH_INTERNAL_ERROR_MESSAGE, AUTH_SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/authErrorMessage'
import { summarizeServerError } from '@/lib/serverErrorLog'
import { InvalidJsonBodyError, RequestBodyTooLargeError, readLimitedJson } from '@/lib/limitedJsonBody'
import { prisma } from '@/lib/prisma'
import { consumeRateLimit } from '@/lib/sharedRateLimit'
import { signStepUpToken, STEP_UP_TTL_SECONDS } from '@/lib/stepUp'

const STEP_UP_LIMIT = { limit: 10, windowMs: 15 * 60_000 }

export async function POST(request: NextRequest) {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: '未登录' }, { status: 401 })

    const rateLimit = await consumeRateLimit(`stepup:${session.id}`, STEP_UP_LIMIT).catch((error: unknown) => {
      console.error('Step-up rate limit unavailable:', {
        route: '/api/auth/step-up',
        operation: 'consume_user_limit',
        error: summarizeServerError(error),
      })
      return null
    })
    if (!rateLimit) {
      return NextResponse.json({ error: AUTH_SERVICE_UNAVAILABLE_MESSAGE }, { status: 503 })
    }
    const { allowed, retryAfterMs } = rateLimit
    if (!allowed) {
      return NextResponse.json({ error: '请求过于频繁', retryAfterMs }, {
        status: 429,
        headers: { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) },
      })
    }

    const body = await readLimitedJson(request, 2 * 1024)
    const password = body && typeof body === 'object' && 'password' in body ? body.password : null
    if (typeof password !== 'string' || !password) {
      return NextResponse.json({ error: '密码不正确' }, { status: 400 })
    }

    const user = await prisma.user.findUnique({
      where: { id: session.id },
      select: { password: true, status: true, tokenVersion: true },
    })
    if (!user || user.status !== 'ENABLE' || user.tokenVersion !== (session.tv ?? 0)) {
      return NextResponse.json({ error: '未登录' }, { status: 401 })
    }
    if (!user.password || !(await bcrypt.compare(password, user.password))) {
      return NextResponse.json({ error: '密码不正确' }, { status: 400 })
    }

    const stepUpToken = await signStepUpToken({ id: session.id, tokenVersion: user.tokenVersion })
    return NextResponse.json({ stepUpToken, expiresIn: STEP_UP_TTL_SECONDS }, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch (error) {
    if (error instanceof InvalidJsonBodyError || error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    if (error instanceof AuthInfrastructureError) {
      console.error('Step-up auth unavailable:', {
        route: '/api/auth/step-up',
        operation: 'get_session',
        error: summarizeServerError(error),
      })
      return NextResponse.json({ error: AUTH_SERVICE_UNAVAILABLE_MESSAGE }, { status: 503 })
    }
    console.error('Step-up error:', { route: '/api/auth/step-up', error: summarizeServerError(error) })
    return NextResponse.json({ error: AUTH_INTERNAL_ERROR_MESSAGE }, { status: 500 })
  }
}
