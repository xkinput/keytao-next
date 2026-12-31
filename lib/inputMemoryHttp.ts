import { NextResponse } from 'next/server'
import { AuthInfrastructureError, getSession } from '@/lib/auth'
import { consumeRateLimit } from '@/lib/sharedRateLimit'

export const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const

const INPUT_MEMORY_RATE_LIMIT = { limit: 60, windowMs: 60_000 }

export function noStoreJson(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: {
      ...NO_STORE_HEADERS,
      ...(init?.headers ?? {}),
    },
  })
}

export async function inputMemorySession(scope = 'input-memory') {
  const session = await getSession()
  if (!session) {
    return { response: noStoreJson({ error: '未登录' }, { status: 401 }) }
  }
  const rate = await consumeRateLimit(`${scope}:${session.id}`, INPUT_MEMORY_RATE_LIMIT).catch(() => null)
  if (!rate) {
    return { response: noStoreJson({ error: '服务暂不可用' }, { status: 503 }) }
  }
  if (!rate.allowed) {
    return {
      response: noStoreJson(
        { error: '请求过于频繁', retryAfterMs: rate.retryAfterMs },
        {
          status: 429,
          headers: { 'Retry-After': String(Math.max(1, Math.ceil(rate.retryAfterMs / 1000))) },
        },
      ),
    }
  }
  return { session }
}

export function inputMemoryError(error: unknown, status = 500) {
  if (error instanceof AuthInfrastructureError) {
    return noStoreJson({ error: '认证服务暂不可用' }, { status: 503 })
  }
  return noStoreJson({ error: '输入记忆同步失败，请稍后重试' }, { status })
}

export interface InputMemoryMetaPayload {
  revision: number
  count: number
  bytes: number
  updatedAt: string | null
  clearedAt: number | null
  limit: number
  allowed: number
}

export function formatInputMemoryMeta(
  row: {
    revision: number
    count: number
    bytes: number
    updatedAt: Date | null
    clearedAt: Date | null
  } | null,
  limit: number,
): InputMemoryMetaPayload {
  const count = row?.count ?? 0
  return {
    revision: row?.revision ?? 0,
    count,
    bytes: row?.bytes ?? 0,
    updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
    clearedAt: row?.clearedAt ? row.clearedAt.getTime() : null,
    limit,
    allowed: Math.max(limit, count),
  }
}
