import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { hashSync, genSaltSync } from 'bcrypt'
import { hasForbiddenNicknameCharacters, MAX_EMAIL_LENGTH, MAX_NICKNAME_LENGTH, signToken, validatePassword } from '@/lib/auth'
import { AUTH_INTERNAL_ERROR_MESSAGE, AUTH_SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/authErrorMessage'
import { summarizeServerError } from '@/lib/serverErrorLog'
import { InvalidJsonBodyError, readLimitedJson, RequestBodyTooLargeError } from '@/lib/limitedJsonBody'
import { consumeRateLimit } from '@/lib/sharedRateLimit'
import { extractClientIp } from '@/lib/services/aiPredictGuard'
import { verifyTurnstileToken } from '@/lib/turnstile'
import { containsControlCharacters } from '@/lib/validation/phraseInput'

const USERNAME_PATTERN = /^[A-Za-z0-9_\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}-]{2,32}$/u

function clientKey(request: NextRequest) {
  return extractClientIp(request) || 'unknown'
}

export async function POST(request: NextRequest) {
  try {
    const ip = clientKey(request)
    const limit = await consumeRateLimit(`register:ip:${ip}`, { limit: 3, windowMs: 60 * 60 * 1000 }).catch((error: unknown) => {
      console.error('Register rate limit unavailable:', {
        route: '/api/auth/register',
        operation: 'consume_ip_limit',
        error: summarizeServerError(error),
      })
      return null
    })
    if (!limit) return NextResponse.json({ error: AUTH_SERVICE_UNAVAILABLE_MESSAGE }, { status: 503 })
    const { allowed, retryAfterMs } = limit
    if (!allowed) {
      return NextResponse.json(
        { error: '请求过于频繁', retryAfterMs },
        {
          status: 429,
          headers: { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) },
        }
      )
    }

    const dailyLimit = await consumeRateLimit(`register:ip:day:${ip}`, { limit: 6, windowMs: 24 * 60 * 60 * 1000 }).catch((error: unknown) => {
      console.error('Register daily rate limit unavailable:', {
        route: '/api/auth/register',
        operation: 'consume_ip_daily_limit',
        error: summarizeServerError(error),
      })
      return null
    })
    if (!dailyLimit) return NextResponse.json({ error: AUTH_SERVICE_UNAVAILABLE_MESSAGE }, { status: 503 })
    if (!dailyLimit.allowed) {
      return NextResponse.json(
        { error: '今日注册次数已达上限，请明日再试', retryAfterMs: dailyLimit.retryAfterMs },
        {
          status: 429,
          headers: { 'Retry-After': String(Math.ceil(dailyLimit.retryAfterMs / 1000)) },
        }
      )
    }

    const body = await readLimitedJson(request, 4 * 1024)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new InvalidJsonBodyError('请求格式错误')
    }
    const { name, nickname, email, password, turnstileToken } = body as Record<string, unknown>
    const turnstile = await verifyTurnstileToken(
      turnstileToken ?? request.headers.get('x-turnstile-token'),
      ip !== 'unknown' ? ip : undefined,
    )
    if (!turnstile.ok) {
      return NextResponse.json({ error: turnstile.error ?? '安全验证失败' }, { status: 403 })
    }
    const normalizedName = typeof name === 'string' ? name.trim().normalize('NFKC') : ''
    const normalizedNickname = typeof nickname === 'string' ? nickname.trim() : ''
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : ''

    if (!normalizedName) {
      return NextResponse.json(
        { error: '用户名不能为空' },
        { status: 400 }
      )
    }

    if (
      typeof name !== 'string' ||
      containsControlCharacters(name) ||
      /\p{Default_Ignorable_Code_Point}/u.test(normalizedName) ||
      !USERNAME_PATTERN.test(normalizedName)
    ) {
      return NextResponse.json({ error: '用户名须为 2–32 个字母、数字、下划线、连字符或中日韩文字' }, { status: 400 })
    }

    if (typeof nickname === 'string' && (hasForbiddenNicknameCharacters(nickname) || normalizedNickname.length > MAX_NICKNAME_LENGTH)) {
      return NextResponse.json({ error: '昵称格式不正确或过长' }, { status: 400 })
    }

    if (!normalizedEmail) {
      return NextResponse.json(
        { error: '邮箱不能为空' },
        { status: 400 }
      )
    }

    if (normalizedEmail.length > MAX_EMAIL_LENGTH || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return NextResponse.json(
        { error: '邮箱格式不正确' },
        { status: 400 }
      )
    }

    if (typeof password !== 'string') {
      return NextResponse.json({ error: '密码格式不正确' }, { status: 400 })
    }
    const passwordValidation = validatePassword(password, normalizedName)
    if (!passwordValidation.valid) {
      return NextResponse.json(
        { error: passwordValidation.error },
        { status: 400 }
      )
    }

    const existingUser = await prisma.user.findFirst({
      where: {
        OR: [
          { name: normalizedName },
          { email: { equals: normalizedEmail, mode: 'insensitive' } }
        ]
      }
    })

    if (existingUser) {
      return NextResponse.json(
        { error: '用户名或邮箱已存在' },
        { status: 400 }
      )
    }

    const normalRole = await prisma.role.findUnique({
      where: { value: 'R:NORMAL' }
    })

    if (!normalRole) {
      return NextResponse.json(
        { error: '系统配置错误，请联系管理员' },
        { status: 500 }
      )
    }

    const hashedPassword = hashSync(password, genSaltSync(12))

    const user = await prisma.user.create({
      data: {
        name: normalizedName,
        password: hashedPassword,
        nickname: normalizedNickname || normalizedName,
        email: normalizedEmail,
        status: 'ENABLE',
        signUpType: 'USERNAME',
        roles: {
          connect: { id: normalRole.id }
        }
      },
      include: { roles: true }
    })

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
    console.error('Register error:', { route: '/api/auth/register', error: summarizeServerError(error) })
    return NextResponse.json(
      { error: AUTH_INTERNAL_ERROR_MESSAGE },
      { status: 500 }
    )
  }
}
