import { NextRequest, NextResponse } from 'next/server'
import { getSession, signToken, validatePassword } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { consumeRateLimit, peekRateLimit, resetRateLimit } from '@/lib/sharedRateLimit'
import bcrypt from 'bcrypt'

const MAX_PASSWORD_LENGTH = 128

function clientKey(request: NextRequest) {
  const forwardedFor = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return forwardedFor || request.headers.get('x-real-ip')?.trim() || 'unknown'
}

function rateLimited(retryAfterMs: number) {
  return NextResponse.json({ error: '请求过于频繁', retryAfterMs }, {
    status: 429,
    headers: { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) },
  })
}

export async function POST(request: NextRequest) {
  try {
    const session = await getSession()
    if (!session) {
      return NextResponse.json({ error: '未登录' }, { status: 401 })
    }

    const userLimitKey = `pwd:fail:${session.id}`
    const userLimitOptions = { limit: 5, windowMs: 15 * 60_000 }
    const limits = await Promise.all([
      peekRateLimit(userLimitKey, userLimitOptions),
      consumeRateLimit(`pwd:ip:${clientKey(request)}`, { limit: 20, windowMs: 15 * 60_000 }),
    ]).catch(() => null)
    if (!limits) {
      return NextResponse.json({ error: '服务器内部错误' }, { status: 503 })
    }
    const [userLimit, ipLimit] = limits
    if (!userLimit.allowed || !ipLimit.allowed) {
      return rateLimited(Math.max(userLimit.retryAfterMs, ipLimit.retryAfterMs))
    }

    const { currentPassword, newPassword } = await request.json()

    if (typeof currentPassword !== 'string' || !currentPassword) {
      return NextResponse.json({ error: '请输入当前密码' }, { status: 400 })
    }

    if (currentPassword.length > MAX_PASSWORD_LENGTH || typeof newPassword !== 'string' || newPassword.length > MAX_PASSWORD_LENGTH) {
      return NextResponse.json({ error: '密码格式不正确' }, { status: 400 })
    }

    // Get user with password
    const user = await prisma.user.findUnique({
      where: { id: session.id },
      select: { name: true, password: true }
    })

    if (!user || !user.password) {
      return NextResponse.json({ error: '用户不存在' }, { status: 404 })
    }

    const passwordValidation = validatePassword(newPassword, user.name ?? session.name)
    if (!passwordValidation.valid) {
      return NextResponse.json({ error: passwordValidation.error }, { status: 400 })
    }

    // Verify current password
    const isPasswordValid = await bcrypt.compare(currentPassword, user.password)
    try {
      if (isPasswordValid) {
        await resetRateLimit(userLimitKey)
      } else {
        const failureLimit = await consumeRateLimit(userLimitKey, userLimitOptions)
        if (!failureLimit.allowed) return rateLimited(failureLimit.retryAfterMs)
      }
    } catch {
      return NextResponse.json({ error: '服务器内部错误' }, { status: 503 })
    }
    if (!isPasswordValid) {
      return NextResponse.json({ error: '当前密码不正确' }, { status: 400 })
    }

    // Hash new password
    // Same cost as register and the login dummy hash, so login timing does not reveal accounts.
    const hashedPassword = await bcrypt.hash(newPassword, 12)

    const updatedUser = await prisma.$transaction(async (tx) => {
      const [user] = await tx.user.updateManyAndReturn({
        where: { id: session.id, tokenVersion: session.tv ?? 0, status: 'ENABLE' },
        data: { password: hashedPassword, tokenVersion: { increment: 1 } },
        select: { id: true, name: true, tokenVersion: true },
      })

      if (user) {
        await tx.apiKey.updateMany({
          where: { userId: session.id, enabled: true },
          data: { enabled: false, disabledReason: 'password_changed' },
        })
      }
      return user
    })

    if (!updatedUser) {
      return NextResponse.json({ error: '登录已失效，请重新登录' }, { status: 401 })
    }

    const token = await signToken({
      id: updatedUser.id,
      name: updatedUser.name ?? session.name,
      tv: updatedUser.tokenVersion,
    }, session.jti)

    return NextResponse.json({ message: '密码修改成功', token })
  } catch (error) {
    console.error('Change password error:', error)
    return NextResponse.json({ error: '服务器内部错误' }, { status: 500 })
  }
}
