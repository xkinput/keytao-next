import { AuthInfrastructureError, getSession } from '@/lib/auth'
import { readLimitedJson, RequestBodyTooLargeError } from '@/lib/limitedJsonBody'
import {
  isNonZeroDelta,
  parseAiMetricsDelta,
  parseClientPlatformHeader,
  parseClientVersionHeader,
  recordAiMetricsDelta,
} from '@/lib/services/aiAdoptionMetrics'
import { consumeRateLimit } from '@/lib/sharedRateLimit'

export const runtime = 'nodejs'
export const maxDuration = 10

const MAX_AUTH_HEADER_LENGTH = 2048

function hasJsonContentType(request: Request): boolean {
  const contentType = request.headers.get('content-type')?.trim().toLowerCase() ?? ''
  return contentType === 'application/json' || contentType.startsWith('application/json;')
}

function respond(body: Record<string, unknown>, status = 200, retryAfter?: number) {
  const headers = new Headers({
    'Cache-Control': 'no-store, private',
    Pragma: 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  })
  if (retryAfter !== undefined) headers.set('Retry-After', String(retryAfter))
  return Response.json(body, { status, headers })
}

export async function POST(request: Request) {
  if (request.headers.get('sec-fetch-site')?.trim().toLowerCase() === 'cross-site') {
    return respond({ error: '禁止跨站请求' }, 403)
  }
  if (!hasJsonContentType(request)) {
    return respond({ error: '仅支持 application/json 请求' }, 415)
  }
  const authHeader = request.headers.get('authorization')
  if (authHeader && authHeader.length > MAX_AUTH_HEADER_LENGTH) {
    return respond({ error: '未登录' }, 401)
  }

  let session
  try {
    session = await getSession()
  } catch (error) {
    if (error instanceof AuthInfrastructureError) {
      return respond({ error: '认证服务暂不可用' }, 503)
    }
    return respond({ error: '认证失败，请稍后重试' }, 500)
  }
  if (!session) {
    return respond({ error: '未登录' }, 401)
  }

  let body: unknown
  try {
    body = await readLimitedJson(request, 4 * 1024)
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return respond({ error: error.message }, error.status)
    }
    return respond({ error: '请求格式错误' }, 400)
  }

  const delta = parseAiMetricsDelta(body)
  if (!delta) {
    return respond({ error: '仅接受合法的非负整数计数指标' }, 400)
  }

  if (!isNonZeroDelta(delta)) {
    return respond({ ok: true, recorded: false })
  }

  const rate = await consumeRateLimit(`ai:metrics:rpm:${session.id}`, {
    limit: 30,
    windowMs: 60_000,
  }).catch(() => null)
  if (rate && !rate.allowed) {
    return respond({ error: '上报过于频繁，请稍后重试' }, 429, Math.max(1, Math.ceil(rate.retryAfterMs / 1000)))
  }

  const platform = parseClientPlatformHeader(request.headers.get('x-keytao-platform'))
  const version = parseClientVersionHeader(request.headers.get('x-keytao-client-version'))

  try {
    if (platform === 'unknown' && version === '') {
      await recordAiMetricsDelta(session.id, delta)
    } else {
      await recordAiMetricsDelta(session.id, delta, { platform, version })
    }
    return respond({ ok: true, recorded: true })
  } catch (error) {
    console.error('[ai/metrics] recordAiMetricsDelta failed:', error instanceof Error ? error.message : String(error))
    return respond({ error: '统计上报失败' }, 503)
  }
}
