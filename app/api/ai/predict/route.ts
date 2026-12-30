import { randomUUID } from 'node:crypto'
import { after } from 'next/server'
import {
  checkAiQuotaAvailable,
  checkAndConsumeAiQuota,
  claimAiPredictionQuota,
  recordAiUsageTokens,
} from '@/lib/services/aiEntitlement'
import {
  checkAiClientCompatibility,
  LATEST_PREDICT_PROTOCOL,
  LEGACY_V1_DEADLINE_MS,
  parsePredictDeadlineHeader,
  parsePredictProtocolHeader,
} from '@/lib/services/aiCompatibility'
import { AuthInfrastructureError, getSession } from '@/lib/auth'
import { readLimitedJson, RequestBodyTooLargeError } from '@/lib/limitedJsonBody'
import { isModelTimeoutError, predictContinuation, type PredictionComposition, type PredictionItem } from '@/lib/services/aiPredict'
import { openPredictionClaim, sealPredictionClaim } from '@/lib/services/aiPredictClaim'
import {
  checkUnchargedReservation,
  releaseAiUnchargedCall,
  reserveAiUnchargedCall,
} from '@/lib/services/aiUnchargedLimit'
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
  filterSafeHabits,
  isBlockedInputContext,
} from '@/lib/services/aiPredictSafety'
import { consumeRateLimit, decrementRateLimit } from '@/lib/sharedRateLimit'
import { containsControlCharacters } from '@/lib/validation/phraseInput'

export const runtime = 'nodejs'
export const maxDuration = 15

const MAX_AUTH_HEADER_LENGTH = 2048
const DEFAULT_IP_BURST_MAX = 20
const DEFAULT_USER_BURST_MAX = 8
const DEFAULT_USER_RPM = 45
const DEFAULT_IP_RPM = 90
const DEFAULT_USER_CONCURRENCY = 2
const DEFAULT_UNCLAIMED_PREPARE_LIMIT = 20
const UNCLAIMED_PREPARE_WINDOW_MS = 5 * 60_000
const MIN_DEADLINE_MS = 500
const MAX_DEADLINE_MS = 10_000
const MIN_MODEL_BUDGET_MS = 250
const DEADLINE_HEADROOM_MS = 150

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
    timeoutMs: Number.isFinite(timeout) ? Math.min(10_000, Math.max(500, timeout)) : 2500,
    disableThinking,
    effort,
    userBurstMax: optionalPositiveInteger(process.env.AI_PREDICT_USER_BURST_MAX, DEFAULT_USER_BURST_MAX, 2, 60),
    userRpm: optionalPositiveInteger(process.env.AI_PREDICT_USER_RPM, DEFAULT_USER_RPM, 5, 600),
    ipRpm: optionalPositiveInteger(process.env.AI_PREDICT_IP_RPM, DEFAULT_IP_RPM, 10, 1200),
    userConcurrency: optionalPositiveInteger(process.env.AI_PREDICT_USER_CONCURRENCY, DEFAULT_USER_CONCURRENCY, 1, 8),
    unclaimedPrepareLimit: optionalPositiveInteger(
      process.env.AI_PREDICT_UNCLAIMED_LIMIT,
      DEFAULT_UNCLAIMED_PREPARE_LIMIT,
      4,
      120,
    ),
  }
}

const ALLOWED_BODY_KEYS = new Set(['context', 'composing', 'deadlineMs', 'habits'])
const ALLOWED_COMPOSING_KEYS = new Set(['input', 'candidates', 'preedit', 'selectedPrefix'])
const MAX_HABITS_COUNT = 5
const MAX_HABIT_CHARS = 16

function parseHabits(value: unknown): string[] | undefined | null {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > MAX_HABITS_COUNT) return null
  if (value.length === 0) return undefined
  const parsed: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string'
        || !item.isWellFormed()
        || containsControlCharacters(item)
        || containsInvisibleOrBidiCharacters(item)) return null
    const trimmed = item.trim()
    if (!trimmed || [...trimmed].length > MAX_HABIT_CHARS) return null
    if (!seen.has(trimmed)) {
      seen.add(trimmed)
      parsed.push(trimmed)
    }
  }
  return parsed
}

function parseOptionalComposingText(value: unknown, maxChars: number): string | undefined | null {
  if (value === undefined) return undefined
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || !trimmed.isWellFormed() || [...trimmed].length > maxChars
      || containsControlCharacters(trimmed)
      || containsInvisibleOrBidiCharacters(trimmed)) return null
  return trimmed
}

function parseComposing(value: unknown): PredictionComposition | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const keys = Object.keys(value)
  if (keys.length < 2 || keys.length > 4 || !keys.every(key => ALLOWED_COMPOSING_KEYS.has(key))) return null
  const record = value as Record<string, unknown>
  if (typeof record.input !== 'string'
      || !Array.isArray(record.candidates)
      || record.candidates.length < 1 || record.candidates.length > 5) return null

  const input = record.input.trim()
  if (!/^[ -~]{1,64}$/.test(input)
      || !record.candidates.every(candidate => typeof candidate === 'string' && candidate.length > 0
        && candidate.isWellFormed() && [...candidate].length <= 32
        && !containsControlCharacters(candidate)
        && !containsInvisibleOrBidiCharacters(candidate))) return null

  const preedit = parseOptionalComposingText(record.preedit, 64)
  if (preedit === null) return null
  const selectedPrefix = parseOptionalComposingText(record.selectedPrefix, 48)
  if (selectedPrefix === null) return null

  return {
    input,
    candidates: record.candidates as string[],
    ...(preedit ? { preedit } : {}),
    ...(selectedPrefix ? { selectedPrefix } : {}),
  }
}

function parseDeadlineMs(value: unknown): number | undefined | null {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return Math.min(MAX_DEADLINE_MS, Math.max(MIN_DEADLINE_MS, Math.floor(value)))
}

function hasJsonContentType(request: Request): boolean {
  const contentType = request.headers.get('content-type')?.trim().toLowerCase() ?? ''
  return contentType === 'application/json' || contentType.startsWith('application/json;')
}

type PredictResponseBody =
  | { error: string; code?: string; resetAt?: Date; canClaimTrial?: boolean; minProtocol?: number; latestProtocol?: number; minClientVersion?: string }
  | { items: PredictionItem[] }
  | { ready: false; items: [] }
  | { ready: true; claimToken: string; count: number }

export async function POST(request: Request) {
  const started = performance.now()
  const stages: { authEnded?: number; modelStarted?: number } = {}
  const protocolVersion = parsePredictProtocolHeader(request)
  const useTwoPhase = protocolVersion >= 2

  function respond(body: PredictResponseBody, status = 200, retryAfter?: number) {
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
      'X-KeyTao-Predict-Latest-Protocol': String(LATEST_PREDICT_PROTOCOL),
    })
    if (!useTwoPhase) headers.set('X-KeyTao-Upgrade-Recommended', '1')
    if (retryAfter !== undefined) headers.set('Retry-After', String(retryAfter))
    return Response.json(body, { status, headers })
  }

  const compatibility = checkAiClientCompatibility(request, { predictProtocol: protocolVersion })
  if (compatibility.upgradeRequired) {
    return respond(compatibility.body, compatibility.status)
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
  let body: unknown
  try {
    body = await readLimitedJson(request, 20 * 1024)
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return respond({ error: error.message }, error.status)
    return respond({ error: '请求格式错误' }, 400)
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return respond({ error: '请求格式错误' }, 400)
  }

  // Protocol v2 inline claim on the same endpoint (shares the warm Lambda & DB pool with Phase 1).
  if (
    useTwoPhase
    && 'claimToken' in body
    && Object.keys(body).length === 1
    && typeof (body as Record<string, unknown>).claimToken === 'string'
  ) {
    const claimToken = (body as { claimToken: string }).claimToken.trim()
    const opened = openPredictionClaim(claimToken, session.id)
    if (!opened) {
      return respond({ error: 'claim_expired', items: [] } as PredictResponseBody, 410)
    }
    if (request.signal.aborted) {
      return respond({ items: [] }, 499)
    }
    const claimed = await claimAiPredictionQuota(session.id, opened.jti).catch(error => {
      console.error('[ai/predict] inline claim failed:', error instanceof Error ? error.message : String(error))
      return null
    })
    if (!claimed) {
      return respond({ error: 'AI 服务暂不可用' }, 503)
    }
    if (claimed.status === 'replay') {
      recordUserViolation(session.id)
      return respond({ error: 'claim_used' }, 409)
    }
    if (claimed.status === 'denied') {
      const resetAt = claimed.result.body.resetAt
      return respond(
        claimed.result.body,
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

  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > 2 * 1024) {
    return respond({ error: '请求体过大' }, 413)
  }
  if (!('context' in body)
      || Object.keys(body).some(key => !ALLOWED_BODY_KEYS.has(key))
      || typeof body.context !== 'string'
      || containsControlCharacters(body.context)
      || containsInvisibleOrBidiCharacters(body.context)
      || !body.context.isWellFormed()) return respond({ error: '请求格式错误' }, 400)
  const record = body as Record<string, unknown>
  const composing = 'composing' in record ? parseComposing(record.composing) : undefined
  const habits = 'habits' in record ? parseHabits(record.habits) : undefined
  const headerDeadlineMs = parsePredictDeadlineHeader(request)
  const bodyDeadlineMs = 'deadlineMs' in record ? parseDeadlineMs(record.deadlineMs) : undefined
  const deadlineMs = headerDeadlineMs !== undefined ? headerDeadlineMs : bodyDeadlineMs
  const context = (record.context as string).trim()
  if (composing === null || habits === null || deadlineMs === null || (!composing && !context) || [...context].length > 64) {
    return respond({ error: '请求格式错误' }, 400)
  }
  const safeHabits = filterSafeHabits(habits)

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
    return respond(useTwoPhase ? { ready: false, items: [] } : { items: [] })
  }

  // Cap concurrent in-flight model calls per user before touching DB quota or upstream.
  if (!acquireUserSlot(session.id, config.userConcurrency)) {
    return respond({ error: '请求过于频繁，请稍后重试' }, 429, 1)
  }

  try {
    const unclaimedKey = `ai:predict:unclaimed:${session.id}`

    // Run RPM, IP RPM, unclaimed-prepare anti-abuse cap, daily uncharged cap reservation,
    // and read-only quota eligibility check in parallel so DB latency stays ~1 RTT.
    const [rpmLimit, ipRpmLimit, unclaimedLimit, uncharged, quota] = await Promise.all([
      consumeRateLimit(`ai:predict:rpm:${session.id}`, {
        limit: config.userRpm,
        windowMs: 60_000,
      }).catch(() => null),
      clientIp
        ? consumeRateLimit(`ai:predict:ip:${hashIp(clientIp)}`, {
            limit: config.ipRpm,
            windowMs: 60_000,
          }).catch(() => null)
        : Promise.resolve({ allowed: true, retryAfterMs: 0, count: 0 }),
      consumeRateLimit(unclaimedKey, {
        limit: config.unclaimedPrepareLimit,
        windowMs: UNCLAIMED_PREPARE_WINDOW_MS,
      }).catch(() => null),
      reserveAiUnchargedCall(session.id, 'predict').catch(() => null),
      checkAiQuotaAvailable(session.id, 'predict').catch(() => null),
    ])

    if (!rpmLimit || !ipRpmLimit || !unclaimedLimit || !uncharged) {
      if (uncharged) {
        scheduleBackground(() => releaseAiUnchargedCall(
          session.id,
          'predict',
          uncharged.windowStart,
          uncharged.globalWindowStart,
        ))
      }
      return respond({ error: '预测服务暂不可用' }, 503)
    }

    const releaseBoth = () => scheduleBackground(() => Promise.all([
      decrementRateLimit(unclaimedKey),
      releaseAiUnchargedCall(session.id, 'predict', uncharged.windowStart, uncharged.globalWindowStart),
    ]))
    const releaseUncharged = () => scheduleBackground(
      () => releaseAiUnchargedCall(session.id, 'predict', uncharged.windowStart, uncharged.globalWindowStart),
    )

    if (!rpmLimit.allowed) {
      recordUserViolation(session.id)
      releaseBoth()
      return respond({ error: '请求过于频繁，请稍后重试' }, 429, Math.ceil(rpmLimit.retryAfterMs / 1000))
    }
    if (!ipRpmLimit.allowed) {
      releaseBoth()
      return respond({ error: '请求过于频繁，请稍后重试' }, 429, Math.ceil(ipRpmLimit.retryAfterMs / 1000))
    }
    if (!unclaimedLimit.allowed) {
      recordUserViolation(session.id)
      releaseUncharged()
      return respond({ error: '请求过于频繁，请稍后重试' }, 429, Math.ceil(unclaimedLimit.retryAfterMs / 1000))
    }
    if (!quota) {
      releaseBoth()
      return respond({ error: 'AI 服务暂不可用' }, 503)
    }
    if (!quota.allowed) {
      releaseBoth()
      const resetAt = quota.body.resetAt
      return respond(
        quota.body,
        quota.status,
        resetAt ? Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000)) : undefined,
      )
    }

    const unchargedRejection = checkUnchargedReservation(uncharged, quota.dailyLimit)
    if (unchargedRejection) {
      releaseBoth()
      return respond(unchargedRejection.body, unchargedRejection.status, unchargedRejection.retryAfterSec)
    }

    const remainingBudgetMs = deadlineMs !== undefined
      ? Math.floor(deadlineMs - (performance.now() - started) - DEADLINE_HEADROOM_MS)
      : config.timeoutMs
    const clientShortenedTimeout = remainingBudgetMs < config.timeoutMs
    const modelTimeoutMs = Math.min(config.timeoutMs, remainingBudgetMs)

    if (useTwoPhase) {
      if (request.signal.aborted || remainingBudgetMs < MIN_MODEL_BUDGET_MS) {
        releaseBoth()
        return respond({ ready: false, items: [] }, 499)
      }

      const onUsage = async (prompt: unknown, completion: unknown) => {
        scheduleBackground(() => recordAiUsageTokens(session.id, 'predict', prompt, completion, quota.dateKey))
      }
      stages.modelStarted = performance.now()
      try {
        const items = await predictContinuation(
          context,
          {
            ...config,
            timeoutMs: modelTimeoutMs,
            onUsage,
            signal: request.signal,
          },
          composing,
          safeHabits,
        )
        if (request.signal.aborted) {
          return respond({ ready: false, items: [] }, 499)
        }
        if (items.length === 0) {
          scheduleBackground(() => decrementRateLimit(unclaimedKey))
          return respond({ ready: false, items: [] })
        }
        if (deadlineMs !== undefined && performance.now() - started >= deadlineMs) {
          // Missed the client's display window; do not even issue a claim token.
          scheduleBackground(() => decrementRateLimit(unclaimedKey))
          return respond({ ready: false, items: [] }, 499)
        }
        const claimToken = sealPredictionClaim({
          userId: session.id,
          jti: randomUUID(),
          items,
          windowStart: uncharged.windowStart,
          globalWindowStart: uncharged.globalWindowStart,
        })
        return respond({ ready: true, claimToken, count: items.length })
      } catch (error) {
        if (request.signal.aborted) {
          return respond({ ready: false, items: [] }, 499)
        }
        const timedOutByClientDeadline = isModelTimeoutError(error) && clientShortenedTimeout
        if (timedOutByClientDeadline) {
          scheduleBackground(() => decrementRateLimit(unclaimedKey))
        } else {
          releaseBoth()
        }
        return respond({ ready: false, items: [] }, 502)
      }
    }

    // Legacy Protocol v1 (backward-compatible zero-false-charge mode):
    // Only charge quota AFTER non-empty items succeed within the delivery window;
    // any timeout, upstream failure, empty output, or abort charges strictly 0 credits.
    const effectiveLegacyDeadlineMs = deadlineMs ?? Math.max(LEGACY_V1_DEADLINE_MS, config.timeoutMs + DEADLINE_HEADROOM_MS)
    if (request.signal.aborted || remainingBudgetMs < MIN_MODEL_BUDGET_MS) {
      if (request.signal.aborted) {
        releaseUncharged()
      } else {
        releaseBoth()
      }
      return respond({ items: [] }, 499)
    }

    const onUsage = async (prompt: unknown, completion: unknown) => {
      scheduleBackground(() => recordAiUsageTokens(session.id, 'predict', prompt, completion, quota.dateKey))
    }

    stages.modelStarted = performance.now()
    try {
      const items = await predictContinuation(
        context,
        {
          ...config,
          timeoutMs: modelTimeoutMs,
          onUsage,
          signal: request.signal,
        },
        composing,
        safeHabits,
      )
      if (request.signal.aborted) {
        return respond({ items: [] }, 499)
      }
      if (items.length === 0) {
        scheduleBackground(() => decrementRateLimit(unclaimedKey))
        return respond({ items: [] })
      }
      if (performance.now() - started >= effectiveLegacyDeadlineMs) {
        // Missed legacy client's 3s window; never charge for an unseen prediction.
        scheduleBackground(() => decrementRateLimit(unclaimedKey))
        return respond({ items: [] }, 499)
      }
      const consumed = await checkAndConsumeAiQuota(session.id, 'predict').catch(() => null)
      if (!consumed) {
        scheduleBackground(() => decrementRateLimit(unclaimedKey))
        return respond({ error: 'AI 服务暂不可用' }, 503)
      }
      if (!consumed.allowed) {
        scheduleBackground(() => decrementRateLimit(unclaimedKey))
        const resetAt = consumed.body.resetAt
        return respond(
          consumed.body,
          consumed.status,
          resetAt ? Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000)) : undefined,
        )
      }
      releaseBoth()
      return respond({ items })
    } catch (error) {
      if (request.signal.aborted) {
        return respond({ items: [] }, 499)
      }
      const timedOutByClientDeadline = isModelTimeoutError(error) && clientShortenedTimeout
      if (timedOutByClientDeadline) {
        scheduleBackground(() => decrementRateLimit(unclaimedKey))
      } else {
        releaseBoth()
      }
      return respond({ items: [] }, 502)
    }
  } finally {
    releaseUserSlot(session.id)
  }
}
