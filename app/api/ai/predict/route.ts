import { AuthInfrastructureError, getSession } from '@/lib/auth'
import { readLimitedJson, RequestBodyTooLargeError } from '@/lib/limitedJsonBody'
import { predictContinuation, type PredictionComposition, type PredictionItem } from '@/lib/services/aiPredict'
import {
  acquireUserSlot,
  checkDuplicateSpam,
  checkPreAuthIpGuard,
  checkUserBurstAndBan,
  extractClientIp,
  hashIp,
  recordAuthFailure,
  recordUserViolation,
  releaseUserSlot,
} from '@/lib/services/aiPredictGuard'
import {
  containsInvisibleOrBidiCharacters,
  isBlockedInputContext,
} from '@/lib/services/aiPredictSafety'
import { consumeRateLimit } from '@/lib/sharedRateLimit'
import { containsControlCharacters } from '@/lib/validation/phraseInput'

export const runtime = 'nodejs'
export const maxDuration = 15

const shanghaiClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

const MAX_AUTH_HEADER_LENGTH = 2048
const DEFAULT_IP_BURST_MAX = 20
const DEFAULT_USER_BURST_MAX = 8
const DEFAULT_USER_RPM = 45
const DEFAULT_IP_RPM = 90
const DEFAULT_USER_CONCURRENCY = 2

function positiveInteger(value: string) {
  const parsed = Number(value)
  return /^\d+$/.test(value) && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0
}

function optionalPositiveInteger(raw: string | undefined, fallback: number, min: number, max: number) {
  const parsed = positiveInteger(raw?.trim() ?? '')
  return parsed ? Math.min(max, Math.max(min, parsed)) : fallback
}

function readConfig() {
  const base = process.env.AI_PREDICT_BASE_URL?.trim()
  const apiKey = process.env.AI_PREDICT_API_KEY?.trim()
  const model = process.env.AI_PREDICT_MODEL?.trim()
  const allowedUserIds = (process.env.AI_PREDICT_ALLOWED_USER_IDS ?? '')
    .split(',').map(id => positiveInteger(id.trim()))
  const dailyCap = positiveInteger(process.env.AI_PREDICT_DAILY_CAP?.trim() ?? '')
  if (!base || containsControlCharacters(base) || !apiKey || !/^[!-~]+$/.test(apiKey)
      || !model || containsControlCharacters(model)
      || allowedUserIds.includes(0) || !dailyCap) return null

  let url: URL
  try {
    url = new URL(base)
  } catch {
    return null
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:')
      || url.username || url.password || url.search || url.hash) return null

  const timeout = Number(process.env.AI_PREDICT_TIMEOUT_MS?.trim() || '2500')
  const disableThinking = ['1', 'true'].includes(
    (process.env.AI_PREDICT_DISABLE_THINKING ?? '').trim().toLowerCase()
  )
  const configuredEffort = process.env.AI_PREDICT_EFFORT?.trim().toLowerCase()
  const effort: 'low' | 'high' | 'max' | undefined =
    configuredEffort === 'low' || configuredEffort === 'high' || configuredEffort === 'max'
      ? configuredEffort
      : undefined
  return {
    baseUrl: `${url.origin}${url.pathname.replace(/\/+$/, '')}`,
    apiKey,
    model,
    allowedUserIds,
    dailyCap,
    timeoutMs: Number.isFinite(timeout) ? Math.min(10_000, Math.max(500, timeout)) : 2500,
    disableThinking,
    effort,
    userBurstMax: optionalPositiveInteger(process.env.AI_PREDICT_USER_BURST_MAX, DEFAULT_USER_BURST_MAX, 2, 60),
    userRpm: optionalPositiveInteger(process.env.AI_PREDICT_USER_RPM, DEFAULT_USER_RPM, 5, 600),
    ipRpm: optionalPositiveInteger(process.env.AI_PREDICT_IP_RPM, DEFAULT_IP_RPM, 10, 1200),
    userConcurrency: optionalPositiveInteger(process.env.AI_PREDICT_USER_CONCURRENCY, DEFAULT_USER_CONCURRENCY, 1, 8),
  }
}

function parseComposing(value: unknown): PredictionComposition | null {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2
      || !('input' in value) || typeof value.input !== 'string'
      || !('candidates' in value) || !Array.isArray(value.candidates)
      || value.candidates.length < 1 || value.candidates.length > 5) return null

  const input = value.input.trim()
  if (!/^[ -~]{1,32}$/.test(input)
      || !value.candidates.every(candidate => typeof candidate === 'string' && candidate.length > 0
        && candidate.isWellFormed() && [...candidate].length <= 16
        && !containsControlCharacters(candidate)
        && !containsInvisibleOrBidiCharacters(candidate))) return null

  return { input, candidates: value.candidates }
}

function hasJsonContentType(request: Request): boolean {
  const contentType = request.headers.get('content-type')?.trim().toLowerCase() ?? ''
  return contentType === 'application/json' || contentType.startsWith('application/json;')
}

export async function POST(request: Request) {
  const started = performance.now()
  const stages: { authEnded?: number; modelStarted?: number } = {}

  function respond(body: { error: string } | { items: PredictionItem[] }, status = 200, retryAfter?: number) {
    const finished = performance.now()
    const { authEnded, modelStarted } = stages
    const timings = [`auth;dur=${((authEnded ?? finished) - started).toFixed(2)}`]
    if (modelStarted !== undefined) timings.push(`model;dur=${(finished - modelStarted).toFixed(2)}`)
    timings.push(`total;dur=${(finished - started).toFixed(2)}`)
    const headers = new Headers({
      'Server-Timing': timings.join(', '),
      'Cache-Control': 'no-store, private',
      Pragma: 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    })
    if (retryAfter !== undefined) headers.set('Retry-After', String(retryAfter))
    return Response.json(body, { status, headers })
  }

  // Pre-auth header & IP flood protection (rejects abuse before touching JWT/DB).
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

  const clientIp = extractClientIp(request)
  const ipBurstMax = optionalPositiveInteger(
    process.env.AI_PREDICT_IP_BURST_MAX,
    DEFAULT_IP_BURST_MAX,
    4,
    200,
  )
  const ipGuard = checkPreAuthIpGuard(clientIp, { ipBurstMax })
  if (!ipGuard.allowed) {
    return respond({ error: '请求过于频繁，请稍后重试' }, 429, ipGuard.retryAfterSec)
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
  stages.authEnded = performance.now()
  if (!session) {
    recordAuthFailure(clientIp)
    return respond({ error: '未登录' }, 401)
  }

  const config = readConfig()
  if (!config) return respond({ error: 'not_found' }, 404)
  if (!config.allowedUserIds.includes(session.id)) {
    recordAuthFailure(clientIp)
    return respond({ error: '禁止访问' }, 403)
  }

  let body: unknown
  try {
    body = await readLimitedJson(request, 2 * 1024)
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return respond({ error: error.message }, error.status)
    return respond({ error: '请求格式错误' }, 400)
  }
  if (!body || typeof body !== 'object' || !('context' in body)
      || Object.keys(body).some(key => key !== 'context' && key !== 'composing')
      || typeof body.context !== 'string'
      || containsControlCharacters(body.context)
      || containsInvisibleOrBidiCharacters(body.context)
      || !body.context.isWellFormed()) return respond({ error: '请求格式错误' }, 400)
  const composing = 'composing' in body ? parseComposing(body.composing) : undefined
  const context = body.context.trim()
  if (composing === null || (!composing && !context) || [...context].length > 64) {
    return respond({ error: '请求格式错误' }, 400)
  }

  // Per-user short-window burst + temporary abuse ban (0 DB cost).
  const userBurst = checkUserBurstAndBan(session.id, { userBurstMax: config.userBurstMax })
  if (!userBurst.allowed) {
    return respond({ error: '请求过于频繁，请稍后重试' }, 429, userBurst.retryAfterSec)
  }

  // Block identical-payload replay spam bursts.
  const duplicateCheck = checkDuplicateSpam(session.id, context, composing)
  if (!duplicateCheck.allowed) {
    return respond({ error: '请求过于频繁，请稍后重试' }, 429, duplicateCheck.retryAfterSec)
  }

  // Content safety & prompt-injection pre-screening: short-circuit cleanly with empty list.
  if (isBlockedInputContext(context, composing?.candidates)) {
    return respond({ items: [] })
  }

  // Cap concurrent in-flight model calls per user before touching DB quota or upstream.
  if (!acquireUserSlot(session.id, config.userConcurrency)) {
    return respond({ error: '请求过于频繁，请稍后重试' }, 429, 1)
  }

  try {
    // Shared distributed rate limits: per-minute user/IP RPM first, then daily cap.
    const rpmLimit = await consumeRateLimit(`ai:predict:rpm:${session.id}`, {
      limit: config.userRpm,
      windowMs: 60_000,
    }).catch(() => null)
    if (!rpmLimit) return respond({ error: '预测服务暂不可用' }, 503)
    if (!rpmLimit.allowed) {
      recordUserViolation(session.id)
      return respond({ error: '请求过于频繁，请稍后重试' }, 429, Math.ceil(rpmLimit.retryAfterMs / 1000))
    }

    if (clientIp) {
      const ipRpmLimit = await consumeRateLimit(`ai:predict:ip:${hashIp(clientIp)}`, {
        limit: config.ipRpm,
        windowMs: 60_000,
      }).catch(() => null)
      if (!ipRpmLimit) return respond({ error: '预测服务暂不可用' }, 503)
      if (!ipRpmLimit.allowed) {
        return respond({ error: '请求过于频繁，请稍后重试' }, 429, Math.ceil(ipRpmLimit.retryAfterMs / 1000))
      }
    }

    const nowSeconds = Math.floor(Date.now() / 1000)
    const { hour, minute, second } = Object.fromEntries(
      shanghaiClock.formatToParts(nowSeconds * 1000).map(({ type, value }) => [type, value])
    )
    const secondsSinceMidnight = Number(hour) * 3600 + Number(minute) * 60 + Number(second)
    const dailyLimit = await consumeRateLimit(`ai:predict:${session.id}`, {
      limit: config.dailyCap,
      windowMs: 86_400_000,
      windowStart: new Date((nowSeconds - secondsSinceMidnight) * 1000),
    }).catch(() => null)
    if (!dailyLimit) return respond({ error: '预测服务暂不可用' }, 503)
    if (!dailyLimit.allowed) {
      return respond({ error: '已达到每日预测次数上限' }, 429, Math.ceil(dailyLimit.retryAfterMs / 1000))
    }

    stages.modelStarted = performance.now()
    try {
      return respond({ items: await predictContinuation(context, config, composing) })
    } catch {
      return respond({ items: [] }, 502)
    }
  } finally {
    releaseUserSlot(session.id)
  }
}
