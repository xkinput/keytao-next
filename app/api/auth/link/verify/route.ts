import { NextRequest, NextResponse } from 'next/server'
import { verifyBotToken } from '@/lib/botAuth'
import { prisma } from '@/lib/prisma'
import type { BindResult } from '@/lib/types/platform'

const LINK_KEY_PATTERN = /^[A-Z2-9]{6}$/
const MAX_PLATFORM_ID_LENGTH = 64

function invalidLinkKeyResponse() {
  return NextResponse.json<BindResult>(
    { success: false, message: '绑定码不存在或已使用' },
    { status: 404 }
  )
}

/**
 * Verify link key and bind platform account
 * POST /api/auth/link/verify
 * Requires Bot token authentication
 */
export async function POST(request: NextRequest) {
  try {
    // Verify bot token
    if (!await verifyBotToken()) {
      return NextResponse.json({ error: '未授权' }, { status: 401 })
    }

    const body = await request.json()
    const { key, platform, platformId } = body

    if (typeof key !== 'string' || typeof platform !== 'string' || typeof platformId !== 'string' || !key || !platform || !platformId) {
      return NextResponse.json<BindResult>(
        {
          success: false,
          message: '缺少必需参数'
        },
        { status: 400 }
      )
    }

    const normalizedKey = key.trim().toUpperCase()
    const normalizedPlatformId = platformId.trim()

    if (!LINK_KEY_PATTERN.test(normalizedKey) || normalizedPlatformId.length === 0 || normalizedPlatformId.length > MAX_PLATFORM_ID_LENGTH) {
      return NextResponse.json<BindResult>(
        {
          success: false,
          message: '绑定参数格式错误'
        },
        { status: 400 }
      )
    }

    if (!['qq', 'telegram'].includes(platform)) {
      return NextResponse.json<BindResult>(
        {
          success: false,
          message: '不支持的平台'
        },
        { status: 400 }
      )
    }

    // Find link key
    const linkKey = await prisma.linkKey.findFirst({
      where: {
        key: normalizedKey,
        isUsed: false
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            nickname: true,
            qqId: true,
            telegramId: true
          }
        }
      }
    })

    if (!linkKey) {
      return invalidLinkKeyResponse()
    }

    // Check if expired
    if (new Date() > linkKey.expiresAt) {
      await prisma.linkKey.delete({ where: { id: linkKey.id } })
      return NextResponse.json<BindResult>(
        {
          success: false,
          message: '绑定码已过期，请重新生成'
        },
        { status: 400 }
      )
    }

    // Check if this platform ID is already bound to another user
    const fieldName = platform === 'qq' ? 'qqId' : 'telegramId'
    const existingUser = await prisma.user.findFirst({
      where: {
        [fieldName]: normalizedPlatformId,
        id: { not: linkKey.userId }
      }
    })

    if (existingUser) {
      return NextResponse.json<BindResult>(
        {
          success: false,
          message: '该账号已被其他用户绑定'
        },
        { status: 400 }
      )
    }

    // Check if user already has a different account bound
    const currentBinding = linkKey.user[fieldName]
    if (currentBinding && currentBinding !== normalizedPlatformId) {
      return NextResponse.json<BindResult>(
        {
          success: false,
          message: `您已绑定${platform === 'qq' ? 'QQ' : 'Telegram'}账号：${currentBinding}，如需更换请先解绑`
        },
        { status: 400 }
      )
    }

    const bound = await prisma.$transaction(async (tx) => {
      const now = new Date()
      const { count } = await tx.linkKey.updateMany({
        where: { id: linkKey.id, isUsed: false, expiresAt: { gt: now } },
        data: {
          isUsed: true,
          usedAt: now,
          platform,
          platformId: normalizedPlatformId
        }
      })
      if (count !== 1) return false

      await tx.user.update({
        where: { id: linkKey.userId },
        data: { [fieldName]: normalizedPlatformId }
      })
      return true
    })

    if (!bound) return invalidLinkKeyResponse()

    return NextResponse.json<BindResult>({
      success: true,
      message: '绑定成功',
      userId: linkKey.user.id,
      userName: linkKey.user.name ?? undefined,
      userNickname: linkKey.user.nickname ?? undefined
    })
  } catch (error) {
    console.error('Verify link key error:', error)
    return NextResponse.json<BindResult>(
      {
        success: false,
        message: '验证失败，请稍后重试'
      },
      { status: 500 }
    )
  }
}
