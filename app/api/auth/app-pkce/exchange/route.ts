import { createHash, timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { ReauthRequiredError, signToken, verifyAppPkceCode } from '@/lib/auth'
import { InvalidJsonBodyError, readLimitedJson, RequestBodyTooLargeError } from '@/lib/limitedJsonBody'
import { prisma } from '@/lib/prisma'
import { extractClientIp, hashIp } from '@/lib/services/aiPredictGuard'
import { consumeRateLimit } from '@/lib/sharedRateLimit'
import { getUserLevelAndBadges } from '@/lib/userBadges'

const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store, private' } })
}

function sha256Base64Url(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('base64url')
}

export async function POST(request: Request) {
  const ip = extractClientIp(request)
  if (ip) {
    const ipLimit = await consumeRateLimit(`auth:pkce:exchange:ip:${hashIp(ip)}`, {
      limit: 20,
      windowMs: 60_000,
    }).catch(() => null)
    if (!ipLimit) return jsonNoStore({ error: '认证服务暂不可用' }, 503)
    if (!ipLimit.allowed) return jsonNoStore({ error: '请求过于频繁，请稍后重试' }, 429)
  }

  let body: unknown
  try {
    body = await readLimitedJson(request, 4 * 1024)
  } catch (error) {
    if (error instanceof InvalidJsonBodyError || error instanceof RequestBodyTooLargeError) {
      return jsonNoStore({ error: error.message }, error.status)
    }
    return jsonNoStore({ error: '请求格式错误' }, 400)
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonNoStore({ error: '请求格式错误' }, 400)
  }
  const { code, codeVerifier } = body as Record<string, unknown>
  if (
    typeof code !== 'string' || !code || code.length > 2048
    || typeof codeVerifier !== 'string' || !CODE_VERIFIER_PATTERN.test(codeVerifier)
  ) {
    return jsonNoStore({ error: '登录授权码或校验参数无效' }, 400)
  }

  const verified = await verifyAppPkceCode(code).catch(() => null)
  if (!verified) {
    return jsonNoStore({ error: '授权码已过期或无效，请在 App 中重新发起登录' }, 401)
  }

  const computed = Buffer.from(sha256Base64Url(codeVerifier), 'utf8')
  const expected = Buffer.from(verified.codeChallenge, 'utf8')
  if (computed.length !== expected.length || !timingSafeEqual(computed, expected)) {
    return jsonNoStore({ error: '授权校验失败' }, 401)
  }

  // Enforce single-use authorization code via PostgreSQL atomic counter (3-min window > 60s code TTL).
  const singleUse = await consumeRateLimit(`auth:pkce:jti:${verified.jti}`, {
    limit: 1,
    windowMs: 180_000,
  }).catch(() => null)
  if (!singleUse) return jsonNoStore({ error: '认证服务暂不可用' }, 503)
  if (!singleUse.allowed) {
    return jsonNoStore({ error: '该授权码已使用，请重新发起登录' }, 401)
  }

  const user = await prisma.user.findUnique({
    where: { id: verified.id },
    include: { roles: true },
  })
  if (!user || user.status !== 'ENABLE' || user.tokenVersion !== verified.tv) {
    return jsonNoStore({ error: '账号状态异常或登录态已失效' }, 401)
  }

  try {
    const token = await signToken({
      id: user.id,
      name: user.name!,
      tv: user.tokenVersion,
      auth_time: verified.authTime,
    })
    await consumeRateLimit(`auth:pkce:done:${user.id}:${verified.jti}`, {
      limit: 1,
      windowMs: 300_000,
      windowStart: new Date(),
    }).catch(() => null)
    return jsonNoStore({
      user: {
        id: user.id,
        name: user.name,
        nickname: user.nickname,
        email: user.email,
        roles: user.roles,
        ...(await getUserLevelAndBadges(user.id)),
      },
      token,
    })
  } catch (error) {
    if (error instanceof ReauthRequiredError) {
      return jsonNoStore({ error: '登录会话已过期，请在网页重新登录' }, 401)
    }
    return jsonNoStore({ error: '签发登录凭证失败' }, 500)
  }
}
