import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { AuthInfrastructureError, getSession, signAppPkceCode } from '@/lib/auth'
import { InvalidJsonBodyError, readLimitedJson, RequestBodyTooLargeError } from '@/lib/limitedJsonBody'
import { prisma } from '@/lib/prisma'
import { consumeRateLimit } from '@/lib/sharedRateLimit'

const CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43,128}$/
const STATE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store, private' } })
}

export async function POST(request: Request) {
  if (request.headers.get('sec-fetch-site')?.trim().toLowerCase() === 'cross-site') {
    return jsonNoStore({ error: '禁止跨站请求' }, 403)
  }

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

  const limit = await consumeRateLimit(`auth:pkce:authorize:${session.id}`, {
    limit: 12,
    windowMs: 60_000,
  }).catch(() => null)
  if (!limit) return jsonNoStore({ error: '认证服务暂不可用' }, 503)
  if (!limit.allowed) return jsonNoStore({ error: '操作过于频繁，请稍后重试' }, 429)

  let body: unknown
  try {
    body = await readLimitedJson(request, 2 * 1024)
  } catch (error) {
    if (error instanceof InvalidJsonBodyError || error instanceof RequestBodyTooLargeError) {
      return jsonNoStore({ error: error.message }, error.status)
    }
    return jsonNoStore({ error: '请求格式错误' }, 400)
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonNoStore({ error: '请求格式错误' }, 400)
  }
  const { codeChallenge, state } = body as Record<string, unknown>
  if (
    typeof codeChallenge !== 'string' || !CODE_CHALLENGE_PATTERN.test(codeChallenge)
    || typeof state !== 'string' || !STATE_PATTERN.test(state)
  ) {
    return jsonNoStore({ error: '授权参数无效，请从 KeyTao App 重新发起登录' }, 400)
  }

  const user = await prisma.user.findUnique({
    where: { id: session.id },
    select: { id: true, status: true, tokenVersion: true },
  })
  if (!user || user.status !== 'ENABLE' || user.tokenVersion !== (session.tv ?? 0)) {
    return jsonNoStore({ error: '登录态已失效，请重新登录' }, 401)
  }

  const jti = randomUUID()
  const code = await signAppPkceCode({
    userId: user.id,
    tv: user.tokenVersion,
    codeChallenge,
    jti,
    authTime: session.auth_time,
  })
  const callbackUrl = `keytao://ime/auth-callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`
  return jsonNoStore({ code, callbackUrl, jti, expiresIn: 60 })
}
