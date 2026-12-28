import { NextResponse } from 'next/server'
import { AuthInfrastructureError, getSession } from '@/lib/auth'
import { prisma } from '@/lib/prisma'

const ADMIN_AUTH_ERROR_HEADERS = { 'Cache-Control': 'private, no-store' } as const

/**
 * 检查用户是否为管理员
 */
export async function checkAdminPermission() {
  // 获取当前会话
  let session
  try {
    session = await getSession()
  } catch (error) {
    if (!(error instanceof AuthInfrastructureError)) throw error
    return {
      authorized: false,
      response: NextResponse.json(
        { error: '认证服务暂不可用' },
        { status: 503, headers: ADMIN_AUTH_ERROR_HEADERS }
      )
    }
  }

  if (!session) {
    return {
      authorized: false,
      response: NextResponse.json(
        { error: '未登录' },
        { status: 401, headers: ADMIN_AUTH_ERROR_HEADERS }
      )
    }
  }

  // 查询用户及其角色
  const user = await prisma.user.findUnique({
    where: { id: session.id },
    include: {
      roles: true
    }
  })

  if (!user) {
    return {
      authorized: false,
      response: NextResponse.json(
        { error: '用户不存在' },
        { status: 404, headers: ADMIN_AUTH_ERROR_HEADERS }
      )
    }
  }

  const isAdmin = user.roles.some((role: { value: string }) => ["R:ROOT", "R:MANAGER"].includes(role.value))

  if (!isAdmin) {
    return {
      authorized: false,
      response: NextResponse.json(
        { error: '权限不足' },
        { status: 403, headers: ADMIN_AUTH_ERROR_HEADERS }
      )
    }
  }

  return {
    authorized: true,
    user,
    session
  }
}

export async function checkIsAdmin(userId: number): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { roles: { select: { value: true } } }
  })
  return user?.roles.some(r => ['R:ROOT', 'R:MANAGER'].includes(r.value)) ?? false
}

/**
 * Check if user is ROOT admin (initial administrator)
 */
export async function checkRootAdminPermission() {
  let session
  try {
    session = await getSession()
  } catch (error) {
    if (!(error instanceof AuthInfrastructureError)) throw error
    return {
      authorized: false,
      response: NextResponse.json({ error: '认证服务暂不可用' }, { status: 503 })
    }
  }

  if (!session) {
    return {
      authorized: false,
      response: NextResponse.json({ error: '未登录' }, { status: 401 })
    }
  }

  const user = await prisma.user.findUnique({
    where: { id: session.id },
    include: {
      roles: true
    }
  })

  if (!user) {
    return {
      authorized: false,
      response: NextResponse.json({ error: '用户不存在' }, { status: 404 })
    }
  }

  const isRootAdmin = user.roles.some((role: { value: string }) => role.value === "R:ROOT")

  if (!isRootAdmin) {
    return {
      authorized: false,
      response: NextResponse.json({ error: '权限不足，仅初始管理员可访问' }, { status: 403 })
    }
  }

  return {
    authorized: true,
    user,
    session
  }
}
