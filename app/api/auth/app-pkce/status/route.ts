import { NextResponse } from 'next/server'
import { AuthInfrastructureError, getSession } from '@/lib/auth'
import { peekRateLimit } from '@/lib/sharedRateLimit'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const COMPLETION_TTL_MS = 300_000

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store, private' } })
}

export async function GET(request: Request) {
  let session
  try {
    session = await getSession()
  } catch (error) {
    if (error instanceof AuthInfrastructureError) {
      return jsonNoStore({ error: '认证服务暂不可用' }, 503)
    }
    return jsonNoStore({ error: '认证失败' }, 500)
  }
  if (!session) return jsonNoStore({ error: '请先登录网页账号' }, 401)

  const jti = new URL(request.url).searchParams.get('jti')?.trim() ?? ''
  if (!UUID_PATTERN.test(jti)) {
    return jsonNoStore({ error: '授权会话标识无效' }, 400)
  }

  const marker = await peekRateLimit(`auth:pkce:done:${session.id}:${jti}`, {
    limit: 1,
    windowMs: COMPLETION_TTL_MS,
    windowStart: new Date(Date.now() - COMPLETION_TTL_MS),
  }).catch(() => null)
  if (!marker) return jsonNoStore({ error: '认证服务暂不可用' }, 503)

  return jsonNoStore({ completed: marker.count > 0 })
}
