import { after } from 'next/server'
import {
  checkAiQuotaAvailable,
  checkAndConsumeAiQuota,
  recordAiUsageTokens,
} from '@/lib/services/aiEntitlement'
import { checkAiClientCompatibility } from '@/lib/services/aiCompatibility'
import { AuthInfrastructureError, getSession } from '@/lib/auth'
import { readLimitedJson, RequestBodyTooLargeError } from '@/lib/limitedJsonBody'
import {
  acquireUserSlot,
  checkPreAuthIpGuard,
  checkUserBurstAndBan,
  extractClientIp,
  hashIp,
  recordAuthFailure,
  recordUserViolation,
  releaseUserSlot,
} from '@/lib/services/aiPredictGuard'
import {
  containsBidiOverrideCharacters,
  isBlockedTransformInput,
  stripHarmlessInvisibleCharacters,
} from '@/lib/services/aiPredictSafety'
import {
  containsDisallowedTransformControlChars,
  DEFAULT_POLISH_STYLE,
  DEFAULT_TRANSLATE_TARGET,
  isAiPolishStyle,
  isAiTransformMode,
  isAiTranslateTarget,
  MAX_TRANSFORM_TEXT_CHARS,
  transformText,
  type AiPolishStyle,
  type AiTranslateTarget,
} from '@/lib/services/aiTransform'
import {
  checkUnchargedReservation,
  releaseAiUnchargedCall,
  reserveAiUnchargedCall,
} from '@/lib/services/aiUnchargedLimit'
import { consumeRateLimit } from '@/lib/sharedRateLimit'
import { containsControlCharacters } from '@/lib/validation/phraseInput'

export const runtime = 'nodejs'
export const maxDuration = 20

const MAX_AUTH_HEADER_LENGTH = 2048
const DEFAULT_IP_BURST_MAX = 20
const DEFAULT_USER_BURST_MAX = 8
const DEFAULT_USER_RPM = 30
const DEFAULT_IP_RPM = 60
const DEFAULT_USER_CONCURRENCY = 2

function scheduleBackground(task: () => Promise<unknown>) {
  try {
    after(() => task().catch(() => undefined))
  } catch {
    void task().catch(() => undefined)
  }
}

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
  if (!base || containsControlCharacters(base) || !apiKey || !/^[!-~]+$/.test(apiKey)
      || !model || containsControlCharacters(model)) return null

  let url: URL
  try {
    url = new URL(base)
  } catch {
    return null
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:')
      || url.username || url.password || url.search || url.hash) return null

  const timeout = Number(process.env.AI_TRANSFORM_TIMEOUT_MS?.trim() || process.env.AI_PREDICT_TIMEOUT_MS?.trim() || '10000')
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
    timeoutMs: Number.isFinite(timeout) ? Math.min(15_000, Math.max(1000, timeout)) : 10_000,
    disableThinking,
    effort,
    userBurstMax: optionalPositiveInteger(process.env.AI_TRANSFORM_USER_BURST_MAX, DEFAULT_USER_BURST_MAX, 2, 60),
    userRpm: optionalPositiveInteger(process.env.AI_TRANSFORM_USER_RPM, DEFAULT_USER_RPM, 5, 600),
    ipRpm: optionalPositiveInteger(process.env.AI_TRANSFORM_IP_RPM, DEFAULT_IP_RPM, 10, 1200),
    userConcurrency: optionalPositiveInteger(process.env.AI_PREDICT_USER_CONCURRENCY, DEFAULT_USER_CONCURRENCY, 1, 8),
  }
}

function hasJsonContentType(request: Request): boolean {
  const contentType = request.headers.get('content-type')?.trim().toLowerCase() ?? ''
  return contentType === 'application/json' || contentType.startsWith('application/json;')
}

const ALLOWED_KEYS = new Set(['mode', 'text', 'targetLang', 'style'])

export async function POST(request: Request) {
  const started = performance.now()
  const stages: { authEnded?: number; modelStarted?: number } = {}

  function respond(body: unknown, status = 200, retryAfter?: number) {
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

  const compatibility = checkAiClientCompatibility(request)
  if (compatibility.upgradeRequired) {
    return respond(compatibility.body, compatibility.status)
  }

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
  let body: unknown
  try {
    body = await readLimitedJson(request, 4 * 1024)
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return respond({ error: error.message }, error.status)
    return respond({ error: '请求格式错误' }, 400)
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return respond({ error: '请求格式错误' }, 400)
  }
  const record = body as Record<string, unknown>
  if (Object.keys(record).some(key => !ALLOWED_KEYS.has(key))) {
    return respond({ error: '请求格式错误' }, 400)
  }
  if (!isAiTransformMode(record.mode) || typeof record.text !== 'string') {
    return respond({ error: '请求格式错误' }, 400)
  }
  if (
    !record.text.isWellFormed()
    || containsDisallowedTransformControlChars(record.text)
    || containsBidiOverrideCharacters(record.text)
  ) {
    return respond({ error: '请求格式错误' }, 400)
  }

  const text = stripHarmlessInvisibleCharacters(record.text)
    .replace(/\r\n?|\u2028|\u2029/g, '\n')
    .trim()
  if (!text || [...text].length > MAX_TRANSFORM_TEXT_CHARS) {
    return respond({ error: '文本长度需在 1 到 500 字之间' }, 400)
  }

  let targetLang: AiTranslateTarget | undefined
  if (record.targetLang !== undefined) {
    if (!isAiTranslateTarget(record.targetLang)) {
      return respond({ error: '不支持的目标语言' }, 400)
    }
    targetLang = record.targetLang
  }

  let style: AiPolishStyle | undefined
  if (record.style !== undefined) {
    if (!isAiPolishStyle(record.style)) {
      return respond({ error: '不支持的润色风格' }, 400)
    }
    style = record.style
  }

  const userBurst = checkUserBurstAndBan(session.id, { userBurstMax: config.userBurstMax })
  if (!userBurst.allowed) {
    return respond({ error: '请求过于频繁，请稍后重试' }, 429, userBurst.retryAfterSec)
  }

  if (isBlockedTransformInput(text)) {
    return respond({ error: '当前内容不支持 AI 处理' }, 422)
  }

  if (!acquireUserSlot(session.id, config.userConcurrency)) {
    return respond({ error: '请求过于频繁，请稍后重试' }, 429, 1)
  }

  try {
    const [rpmLimit, ipRpmLimit, uncharged, quotaCheck] = await Promise.all([
      consumeRateLimit(`ai:transform:rpm:${session.id}`, {
        limit: config.userRpm,
        windowMs: 60_000,
      }).catch(() => null),
      clientIp
        ? consumeRateLimit(`ai:transform:ip:${hashIp(clientIp)}`, {
            limit: config.ipRpm,
            windowMs: 60_000,
          }).catch(() => null)
        : Promise.resolve({ allowed: true, retryAfterMs: 0, count: 0 }),
      reserveAiUnchargedCall(session.id, 'transform').catch(() => null),
      checkAiQuotaAvailable(session.id, 'transform').catch(() => null),
    ])
    if (!rpmLimit || !ipRpmLimit || !uncharged) {
      if (uncharged) {
        scheduleBackground(() => releaseAiUnchargedCall(
          session.id,
          'transform',
          uncharged.windowStart,
          uncharged.globalWindowStart,
        ))
      }
      return respond({ error: 'AI 服务暂不可用' }, 503)
    }
    const releaseUncharged = () => scheduleBackground(
      () => releaseAiUnchargedCall(session.id, 'transform', uncharged.windowStart, uncharged.globalWindowStart),
    )

    if (!rpmLimit.allowed) {
      recordUserViolation(session.id)
      releaseUncharged()
      return respond({ error: '请求过于频繁，请稍后重试' }, 429, Math.ceil(rpmLimit.retryAfterMs / 1000))
    }
    if (!ipRpmLimit.allowed) {
      releaseUncharged()
      return respond({ error: '请求过于频繁，请稍后重试' }, 429, Math.ceil(ipRpmLimit.retryAfterMs / 1000))
    }
    if (!quotaCheck) {
      releaseUncharged()
      return respond({ error: 'AI 服务暂不可用' }, 503)
    }
    if (!quotaCheck.allowed) {
      releaseUncharged()
      const resetAt = quotaCheck.body.resetAt
      return respond(
        quotaCheck.body,
        quotaCheck.status,
        resetAt ? Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000)) : undefined,
      )
    }

    const unchargedRejection = checkUnchargedReservation(uncharged, quotaCheck.dailyLimit)
    if (unchargedRejection) {
      releaseUncharged()
      return respond(unchargedRejection.body, unchargedRejection.status, unchargedRejection.retryAfterSec)
    }

    if (request.signal.aborted) {
      releaseUncharged()
      return respond({ error: '请求已取消' }, 499)
    }

    const onUsage = (prompt: unknown, completion: unknown) => {
      scheduleBackground(() => recordAiUsageTokens(session.id, 'transform', prompt, completion, quotaCheck.dateKey))
    }

    stages.modelStarted = performance.now()
    try {
      const transformed = await transformText(
        record.mode === 'translate'
          ? { mode: 'translate', text, targetLang: targetLang ?? DEFAULT_TRANSLATE_TARGET }
          : { mode: 'polish', text, style: style ?? DEFAULT_POLISH_STYLE },
        { ...config, onUsage, signal: request.signal },
      )
      if (request.signal.aborted) {
        return respond({ error: '请求已取消' }, 499)
      }
      if (!transformed) {
        return respond({ error: 'AI 未返回有效结果，请重试' }, 502)
      }
      const consumed = await checkAndConsumeAiQuota(session.id, 'transform').catch(() => null)
      if (!consumed) return respond({ error: 'AI 服务暂不可用' }, 503)
      if (!consumed.allowed) {
        const resetAt = consumed.body.resetAt
        return respond(
          consumed.body,
          consumed.status,
          resetAt ? Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000)) : undefined,
        )
      }
      releaseUncharged()
      return respond(transformed)
    } catch {
      if (request.signal.aborted) {
        return respond({ error: '请求已取消' }, 499)
      }
      releaseUncharged()
      return respond({ error: 'AI 服务暂时不可用，请稍后重试' }, 502)
    }
  } finally {
    releaseUserSlot(session.id)
  }
}
