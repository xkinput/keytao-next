import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sealPredictionClaim } from '@/lib/services/aiPredictClaim'

const { getSession, claimAiPredictionQuota, decrementRateLimit } = vi.hoisted(() => ({
  getSession: vi.fn(),
  claimAiPredictionQuota: vi.fn(),
  decrementRateLimit: vi.fn(),
}))

vi.mock('@/lib/auth', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/auth')>(),
  getSession,
}))
vi.mock('@/lib/services/aiEntitlement', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/services/aiEntitlement')>(),
  claimAiPredictionQuota,
}))
vi.mock('@/lib/sharedRateLimit', () => ({ decrementRateLimit }))

let post: typeof import('./route').POST

const items = [
  { text: '继续加油', kind: 'phrase' as const },
  { text: '好的', kind: 'word' as const },
]

function makeRequest(body: unknown) {
  return new Request('http://localhost/api/ai/predict/claim', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer test-token',
    },
    body: JSON.stringify(body),
  })
}

beforeEach(async () => {
  vi.resetModules()
  getSession.mockReset().mockResolvedValue({ id: 7, name: 'test-user' })
  claimAiPredictionQuota.mockReset().mockResolvedValue({ status: 'ok', dateKey: '2026-12-22', source: 'plan' })
  decrementRateLimit.mockReset().mockResolvedValue(undefined)
  post = (await import('./route')).POST
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('POST /api/ai/predict/claim', () => {
  it('atomically consumes quota once and reveals decrypted items for the owning user', async () => {
    const claimToken = sealPredictionClaim({ userId: 7, jti: 'claim-jti-0001', items })
    const res = await post(makeRequest({ claimToken }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ items })
    expect(claimAiPredictionQuota).toHaveBeenCalledWith(7, 'claim-jti-0001')
    expect(decrementRateLimit).toHaveBeenCalledWith('ai:predict:unclaimed:7')
  })

  it('rejects replayed claim tokens with 409 and reveals no items', async () => {
    claimAiPredictionQuota.mockResolvedValueOnce({ status: 'replay' })
    const claimToken = sealPredictionClaim({ userId: 7, jti: 'claim-jti-replay', items })
    const res = await post(makeRequest({ claimToken }))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'claim_used', items: [] })
    expect(decrementRateLimit).not.toHaveBeenCalled()
  })

  it('rejects cross-user, expired, or tampered tokens with 410 without touching quota', async () => {
    const wrongUser = sealPredictionClaim({ userId: 99, jti: 'claim-jti-other', items })
    const expired = sealPredictionClaim({ userId: 7, jti: 'claim-jti-old', items, nowMs: Date.now() - 20_000 })

    expect((await post(makeRequest({ claimToken: wrongUser }))).status).toBe(410)
    expect((await post(makeRequest({ claimToken: expired }))).status).toBe(410)
    expect((await post(makeRequest({ claimToken: 'tampered_token_value' }))).status).toBe(410)
    expect(claimAiPredictionQuota).not.toHaveBeenCalled()
  })

  it('propagates quota exhaustion errors without revealing items', async () => {
    const resetAt = new Date(Date.now() + 60_000)
    claimAiPredictionQuota.mockResolvedValueOnce({
      status: 'denied',
      result: {
        allowed: false,
        status: 429,
        body: { error: '已达到每日 AI 额度', code: 'DAILY_QUOTA_EXCEEDED', resetAt },
      },
    })
    const claimToken = sealPredictionClaim({ userId: 7, jti: 'claim-jti-limit', items })
    const res = await post(makeRequest({ claimToken }))
    expect(res.status).toBe(429)
    expect(await res.json()).toEqual({
      error: '已达到每日 AI 额度',
      code: 'DAILY_QUOTA_EXCEEDED',
      resetAt: resetAt.toISOString(),
      items: [],
    })
    expect(decrementRateLimit).not.toHaveBeenCalled()
  })

  it('releases user and global uncharged counters scoped to the prepare windowStart (including after midnight)', async () => {
    const yesterdayWindowStart = new Date('2026-12-27T16:00:00.000Z')
    const claimToken = sealPredictionClaim({
      userId: 7,
      jti: 'claim-jti-midnight',
      items,
      windowStart: yesterdayWindowStart,
    })
    const res = await post(makeRequest({ claimToken }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ items })
    expect(decrementRateLimit).toHaveBeenCalledWith('ai:predict:unclaimed:7')
    expect(decrementRateLimit).toHaveBeenCalledWith('ai:predict:uncharged:7', { windowStart: yesterdayWindowStart })
    expect(decrementRateLimit).toHaveBeenCalledWith('ai:predict:uncharged:global', { windowStart: yesterdayWindowStart })
  })
})
