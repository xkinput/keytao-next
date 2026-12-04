import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getUserLevelAndBadges } from '@/lib/userBadges'
import { compare } from 'bcrypt'
import { signToken } from '@/lib/auth'
import { InvalidJsonBodyError, readLimitedJson, RequestBodyTooLargeError } from '@/lib/limitedJsonBody'
import { checkRateLimit } from '@/lib/rateLimit'
import { consumeRateLimit, peekRateLimit, resetRateLimit } from '@/lib/sharedRateLimit'

const DUMMY_PASSWORD_HASH = '$2b$12$f02VQIoPxHAgzF07dhHXHedAQeNXwWhxHDgp7jCeMU5HCwwu9Ah7S'
const ACCOUNT_LIMIT = { limit: 10, windowMs: 15 * 60 * 1000 }
const INVALID_CREDENTIALS = { error: '用户名或密码错误' }

function clientKey(request: NextRequest) {
  const forwardedFor = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return forwardedFor || request.headers.get('x-real-ip')?.trim() || 'unknown'
}

function rateLimitUnavailable() {
  return NextResponse.json({ error: '登录失败' }, { status: 503 })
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
    const ipLimit = await consumeRateLimit(`login:ip:${ip}`, { limit: 30, windowMs: 10 * 60 * 1000 }).catch(() => null)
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
    const { name, password } = body as Record<string, unknown>

    if (typeof name !== 'string' || !name || typeof password !== 'string' || !password) {
      return NextResponse.json(
        { error: '用户名和密码不能为空' },
        { status: 400 }
      )
    }

    const normalizedName = name.trim().normalize('NFKC')
    const accountKey = `login:fail:${normalizedName}`
    const accountLimit = await peekRateLimit(accountKey, ACCOUNT_LIMIT).catch(() => null)
    if (!accountLimit) return rateLimitUnavailable()
    if (!accountLimit.allowed) return accountRateLimited(accountLimit.retryAfterMs)

    // Register stores trimmed NFKC names; older accounts keep their exact spelling.
    const user = await prisma.user.findFirst({
      where: { name: { in: [...new Set([name, normalizedName])] } },
      include: { roles: true }
    })

    const valid = await compare(password, user?.password || DUMMY_PASSWORD_HASH)
    if (!user?.password || !valid) {
      const failureLimit = await consumeRateLimit(accountKey, ACCOUNT_LIMIT).catch(() => null)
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

    const reset = await resetRateLimit(accountKey).then(() => true, () => false)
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
    console.error('Login error:', error)
    return NextResponse.json(
      { error: '登录失败' },
      { status: 500 }
    )
  }
}
