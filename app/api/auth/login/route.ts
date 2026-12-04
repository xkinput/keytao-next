import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { compare } from 'bcrypt'
import { signToken } from '@/lib/auth'
import { InvalidJsonBodyError, readLimitedJson, RequestBodyTooLargeError } from '@/lib/limitedJsonBody'
import { checkRateLimit } from '@/lib/rateLimit'

const DUMMY_PASSWORD_HASH = '$2b$12$f02VQIoPxHAgzF07dhHXHedAQeNXwWhxHDgp7jCeMU5HCwwu9Ah7S'

function clientKey(request: NextRequest) {
  const forwardedFor = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return forwardedFor || request.headers.get('x-real-ip')?.trim() || 'unknown'
}

export async function POST(request: NextRequest) {
  try {
    const { allowed, retryAfterMs } = checkRateLimit(`auth:login:${clientKey(request)}`)
    if (!allowed) {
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

    // Register stores trimmed NFKC names; older accounts keep their exact spelling.
    const user = await prisma.user.findFirst({
      where: { name: { in: [...new Set([name, name.trim().normalize('NFKC')])] } },
      include: { roles: true }
    })

    const valid = await compare(password, user?.password || DUMMY_PASSWORD_HASH)
    if (!user?.password || !valid) {
      return NextResponse.json(
        { error: '用户名或密码错误' },
        { status: 401 }
      )
    }

    if (user.status !== 'ENABLE') {
      return NextResponse.json(
        { error: '账号已被禁用' },
        { status: 403 }
      )
    }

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
        roles: user.roles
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
