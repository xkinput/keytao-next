import { NextRequest, NextResponse } from 'next/server'
import { getSession, hasForbiddenNicknameCharacters, MAX_EMAIL_LENGTH, MAX_NICKNAME_LENGTH } from '@/lib/auth'
import { InvalidJsonBodyError, readLimitedJson, RequestBodyTooLargeError } from '@/lib/limitedJsonBody'
import { prisma } from '@/lib/prisma'
import { consumeRateLimit } from '@/lib/sharedRateLimit'

export async function POST(request: NextRequest) {
  try {
    const session = await getSession()
    if (!session) {
      return NextResponse.json({ error: '未登录' }, { status: 401 })
    }

    const limit = await consumeRateLimit(`profile:${session.id}`, { limit: 20, windowMs: 60 * 60_000 })
      .catch(() => null)
    if (!limit) {
      return NextResponse.json({ error: '服务器内部错误' }, { status: 503 })
    }
    const { allowed, retryAfterMs } = limit
    if (!allowed) {
      return NextResponse.json({ error: '请求过于频繁', retryAfterMs }, {
        status: 429,
        headers: { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) },
      })
    }

    const body = await readLimitedJson(request, 4 * 1024)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new InvalidJsonBodyError('请求格式错误')
    }
    const { nickname, email, recordGithubContribution } = body as Record<string, unknown>
    const normalizedNickname = typeof nickname === 'string' ? nickname.trim() : ''
    const normalizedEmail = typeof email === 'string' ? email.trim() : ''
    const updatesContribution = recordGithubContribution !== undefined

    if (nickname !== undefined && (typeof nickname !== 'string' || hasForbiddenNicknameCharacters(nickname))) {
      return NextResponse.json({ error: '昵称格式不正确' }, { status: 400 })
    }

    if (email !== undefined && typeof email !== 'string') {
      return NextResponse.json({ error: '邮箱格式不正确' }, { status: 400 })
    }

    if (updatesContribution && typeof recordGithubContribution !== 'boolean') {
      return NextResponse.json({ error: 'GitHub 贡献设置格式不正确' }, { status: 400 })
    }

    if (normalizedNickname.length > MAX_NICKNAME_LENGTH || normalizedEmail.length > MAX_EMAIL_LENGTH) {
      return NextResponse.json({ error: '昵称或邮箱过长' }, { status: 400 })
    }

    // Validate email format if provided
    if (normalizedEmail) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
      if (!emailRegex.test(normalizedEmail)) {
        return NextResponse.json({ error: '邮箱格式不正确' }, { status: 400 })
      }

      // Check if email already exists for another user
      const existingUser = await prisma.user.findFirst({
        where: {
          email: normalizedEmail,
          NOT: { id: session.id }
        }
      })

      if (existingUser) {
        return NextResponse.json({ error: '邮箱已被使用' }, { status: 400 })
      }
    }

    // Update user profile
    const updatedUser = await prisma.user.update({
      where: { id: session.id },
      data: {
        ...(!updatesContribution || nickname !== undefined ? { nickname: normalizedNickname || null } : {}),
        ...(!updatesContribution || email !== undefined ? { email: normalizedEmail || null } : {}),
        ...(updatesContribution && { recordGithubContribution })
      },
      select: {
        id: true,
        name: true,
        nickname: true,
        email: true,
        recordGithubContribution: true
      }
    })

    return NextResponse.json({
      message: '资料更新成功',
      user: updatedUser
    })
  } catch (error) {
    if (error instanceof InvalidJsonBodyError || error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    console.error('Update profile error:', error)
    return NextResponse.json({ error: '服务器内部错误' }, { status: 500 })
  }
}
