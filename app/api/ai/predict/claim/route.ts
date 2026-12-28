import { after } from 'next/server'
import { AuthInfrastructureError, getSession } from '@/lib/auth'
import { readLimitedJson, RequestBodyTooLargeError } from '@/lib/limitedJsonBody'
import { claimAiPredictionQuota } from '@/lib/services/aiEntitlement'
import type { PredictionItem } from '@/lib/services/aiPredict'
import { openPredictionClaim } from '@/lib/services/aiPredictClaim'
import { releaseAiUnchargedCall } from '@/lib/services/aiUnchargedLimit'
import {
  checkPreAuthIpGuard,
  extractClientIp,
  recordAuthFailure,
  recordUserViolation,
} from '@/lib/services/aiPredictGuard'
import { decrementRateLimit } from '@/lib/sharedRateLimit'

export const runtime = 'nodejs'
export const maxDuration = 10

const MAX_AUTH_HEADER_LENGTH = 2048
const DEFAULT_IP_BURST_MAX = 30

function scheduleBackground(task: () => Promise<unknown>) {
  try {
    after(() => task().catch(() => undefined))
  } catch {
    void task().catch(() => undefined)
  }
}

function hasJsonContentType(request: Request): boolean {
  const contentType = request.headers.get('content-type')?.trim().toLowerCase() ?? ''
  return contentType === 'application/json' || contentType.startsWith('application/json;')
}

export async function POST(request: Request) {
  const started = performance.now()
  const stages: { authEnded?: number } = {}

  function respond(
    body: { error: string; code?: string; resetAt?: Date; canClaimTrial?: boolean; items?: PredictionItem[] } | { items: PredictionItem[] },
    status = 200,
    retryAfter?: number,
  ) {
    const finished = performance.now()
    const timings = [
      `auth;dur=${((stages.authEnded ?? finished) - started).toFixed(2)}`,
      `total;dur=${(finished - started).toFixed(2)}`,
    ]
    const headers = new Headers({
      'Server-Timing': timings.join(', '),
      'Cache-Control': 'no-store, private',
      Pragma: 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    })
    if (retryAfter !== undefined) headers.set('Retry-After', String(retryAfter))
    return Response.json(body, { status, headers })
  }

  if (request.headers.get('sec-fetch-site')?.trim().toLowerCase() === 'cross-site') {
    return respond({ error: '禁止跨站请求', items: [] }, 403)
  }
  if (!hasJsonContentType(request)) {
    return respond({ error: '仅支持 application/json 请求', items: [] }, 415)
  }
  const authHeader = request.headers.get('authorization')
  if (authHeader && authHeader.length > MAX_AUTH_HEADER_LENGTH) {
    return respond({ error: '未登录', items: [] }, 401)
  }

  const clientIp = extractClientIp(request)
  const ipGuard = checkPreAuthIpGuard(clientIp, { ipBurstMax: DEFAULT_IP_BURST_MAX })
  if (!ipGuard.allowed) {
    return respond({ error: '请求过于频繁，请稍后重试', items: [] }, 429, ipGuard.retryAfterSec)
  }

  let session
  try {
    session = await getSession()
  } catch (error) {
    if (error instanceof AuthInfrastructureError) {
      return respond({ error: '认证服务暂不可用', items: [] }, 503)
    }
    return respond({ error: '认证失败，请稍后重试', items: [] }, 500)
  }
  stages.authEnded = performance.now()
  if (!session) {
    recordAuthFailure(clientIp)
    return respond({ error: '未登录', items: [] }, 401)
  }

  let body: unknown
  try {
    body = await readLimitedJson(request, 20 * 1024)
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return respond({ error: error.message, items: [] }, error.status)
    }
    return respond({ error: '请求格式错误', items: [] }, 400)
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some(key => key !== 'claimToken')
      || typeof (body as Record<string, unknown>).claimToken !== 'string') {
    return respond({ error: '请求格式错误', items: [] }, 400)
  }

  const claimToken = (body as { claimToken: string }).claimToken.trim()
  const opened = openPredictionClaim(claimToken, session.id)
  if (!opened) {
    return respond({ error: 'claim_expired', items: [] }, 410)
  }

  if (request.signal.aborted) {
    return respond({ items: [] }, 499)
  }

  const claimed = await claimAiPredictionQuota(session.id, opened.jti).catch(error => {
    console.error('[ai/predict/claim] claimAiPredictionQuota failed:', error instanceof Error ? error.message : String(error))
    return null
  })
  if (!claimed) {
    return respond({ error: 'AI 服务暂不可用', items: [] }, 503)
  }
  if (claimed.status === 'replay') {
    recordUserViolation(session.id)
    return respond({ error: 'claim_used', items: [] }, 409)
  }
  if (claimed.status === 'denied') {
    const resetAt = claimed.result.body.resetAt
    return respond(
      { ...claimed.result.body, items: [] },
      claimed.result.status,
      resetAt ? Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000)) : undefined,
    )
  }

  scheduleBackground(() => Promise.all([
    decrementRateLimit(`ai:predict:unclaimed:${session.id}`),
    ...(opened.windowStart
      ? [releaseAiUnchargedCall(session.id, 'predict', opened.windowStart, opened.globalWindowStart)]
      : []),
  ]))
  return respond({ items: opened.items })
}
