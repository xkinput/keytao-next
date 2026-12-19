import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getUserLevelAndBadges } from '@/lib/userBadges'
import { compare } from 'bcrypt'
import { signToken } from '@/lib/auth'
import { AUTH_INTERNAL_ERROR_MESSAGE, AUTH_SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/authErrorMessage'
import { summarizeServerError } from '@/lib/serverErrorLog'
import { InvalidJsonBodyError, readLimitedJson, RequestBodyTooLargeError } from '@/lib/limitedJsonBody'
import { checkRateLimit } from '@/lib/rateLimit'
import { extractClientIp } from '@/lib/services/aiPredictGuard'
import { consumeRateLimit, peekRateLimit, resetRateLimit } from '@/lib/sharedRateLimit'
import { verifyTurnstileToken } from '@/lib/turnstile'

const DUMMY_PASSWORD_HASH = '$2b$12$f02VQIoPxHAgzF07dhHXHedAQeNXwWhxHDgp7jCeMU5HCwwu9Ah7S'
const ACCOUNT_LIMIT = { limit: 10, windowMs: 15 * 60 * 1000 }
const INVALID_CREDENTIALS = { error: '用户名或密码错误' }

function clientKey(request: NextRequest) {
  return extractClientIp(request) || 'unknown'
}

function logRateLimitError(operation: string, error: unknown) {
  console.error('Login rate limit unavailable:', {
    route: '/api/auth/login',
    operation,
    error: summarizeServerError(error),
  })
}

function rateLimitUnavailable() {
  return NextResponse.json({ error: AUTH_SERVICE_UNAVAILABLE_MESSAGE }, { status: 503 })
}

function accountRateLimited(retryAfterMs: number) {
  return NextResponse.json(INVALID_CREDENTIALS, {
    status: 429,
    headers: { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) },
  })
}

export async function POST(request: NextRequest) {
  try {
    const ip = clientKey(request)
    const burstLimit = checkRateLimit(`auth:login:${ip}`)
    const ipLimit = await consumeRateLimit(`login:ip:${ip}`, { limit: 30, windowMs: 10 * 60 * 1000 }).catch((error: unknown) => {
      logRateLimitError('consume_ip_limit', error)
      return null
    })
    if (!ipLimit) return rateLimitUnavailable()
    if (!burstLimit.allowed || !ipLimit.allowed) {
      const retryAfterMs = Math.max(burstLimit.retryAfterMs, ipLimit.retryAfterMs)
      return NextResponse.json(
        { error: '请求过于频繁', retryAfterMs },
        {
          status: 429,
          headers: { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) },
        }
      )
    }

    const body = await readLimitedJson(request, 4 * 1024)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new InvalidJsonBodyError('请求格式错误')
    }
    const { name, password, turnstileToken } = body as Record<string, unknown>

    // Enforce Cloudflare Turnstile on all browser logins (Origin / Sec-Fetch-Site present),
    // whenever a token is supplied, or globally when LOGIN_REQUIRE_TURNSTILE=1 is enabled.
    const isBrowserRequest = Boolean(
      request.headers.get('origin') || request.headers.get('sec-fetch-site'),
    )
    const enforceTurnstile = process.env.LOGIN_REQUIRE_TURNSTILE === '1'
      || isBrowserRequest
      || turnstileToken !== undefined
      || Boolean(request.headers.get('x-turnstile-token'))
    if (enforceTurnstile) {
      const verified = await verifyTurnstileToken(
        turnstileToken ?? request.headers.get('x-turnstile-token'),
        ip !== 'unknown' ? ip : undefined,
      )
      if (!verified.ok) {
        return NextResponse.json({ error: verified.error ?? '安全验证失败' }, { status: 403 })
      }
    }

    if (typeof name !== 'string' || !name || typeof password !== 'string' || !password) {
      return NextResponse.json(
        { error: '用户名和密码不能为空' },
        { status: 400 }
      )
    }

    const normalizedName = name.trim().normalize('NFKC')
    const accountKey = `login:fail:${normalizedName}`
    const accountLimit = await peekRateLimit(accountKey, ACCOUNT_LIMIT).catch((error: unknown) => {
      logRateLimitError('peek_account_limit', error)
      return null
    })
    if (!accountLimit) return rateLimitUnavailable()
    if (!accountLimit.allowed) return accountRateLimited(accountLimit.retryAfterMs)

    // Register stores trimmed NFKC names; older accounts keep their exact spelling.
    const user = await prisma.user.findFirst({
      where: { name: { in: [...new Set([name, normalizedName])] } },
      include: { roles: true }
    })

    const valid = await compare(password, user?.password || DUMMY_PASSWORD_HASH)
    if (!user?.password || !valid) {
      const failureLimit = await consumeRateLimit(accountKey, ACCOUNT_LIMIT).catch((error: unknown) => {
        logRateLimitError('consume_account_limit', error)
        return null
      })
      if (!failureLimit) return rateLimitUnavailable()
      if (!failureLimit.allowed) return accountRateLimited(failureLimit.retryAfterMs)
      return NextResponse.json(INVALID_CREDENTIALS, { status: 401 })
    }

    if (user.status !== 'ENABLE') {
      return NextResponse.json(
        { error: '账号已被禁用' },
        { status: 403 }
      )
    }

    const reset = await resetRateLimit(accountKey).then(
      () => true,
      (error: unknown) => {
        logRateLimitError('reset_account_limit', error)
        return false
      }
    )
    if (!reset) return rateLimitUnavailable()

    const token = await signToken({
      id: user.id,
      name: user.name!,
      tv: user.tokenVersion,
    })

    return NextResponse.json({
      user: {
        id: user.id,
        name: user.name,
        nickname: user.nickname,
        email: user.email,
        roles: user.roles,
        ...(await getUserLevelAndBadges(user.id))
      },
      token
    })
  } catch (error) {
    if (error instanceof InvalidJsonBodyError || error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    console.error('Login error:', { route: '/api/auth/login', error: summarizeServerError(error) })
    return NextResponse.json(
      { error: AUTH_INTERNAL_ERROR_MESSAGE },
      { status: 500 }
    )
  }
}
