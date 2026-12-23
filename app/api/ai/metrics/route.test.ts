import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockGetSession = vi.fn()
const mockConsumeRateLimit = vi.fn()
const mockRecordAiMetricsDelta = vi.fn()

vi.mock('@/lib/auth', () => ({
  getSession: () => mockGetSession(),
  AuthInfrastructureError: class AuthInfrastructureError extends Error {},
}))

vi.mock('@/lib/sharedRateLimit', () => ({
  consumeRateLimit: (...args: unknown[]) => mockConsumeRateLimit(...args),
}))

vi.mock('@/lib/services/aiAdoptionMetrics', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/services/aiAdoptionMetrics')>()
  return {
    ...actual,
    recordAiMetricsDelta: (...args: unknown[]) => mockRecordAiMetricsDelta(...args),
  }
})

import { POST } from './route'

function makeRequest(body: unknown, headers: Record<string, string> = {}) {
  return new Request('http://localhost/api/ai/metrics', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer valid-token',
      ...headers,
    },
    body: JSON.stringify(body),
  })
}

describe('POST /api/ai/metrics', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetSession.mockResolvedValue({ id: 7, name: 'alice' })
    mockConsumeRateLimit.mockResolvedValue({ allowed: true, retryAfterSec: 0 })
    mockRecordAiMetricsDelta.mockResolvedValue(undefined)
  })

  it('rejects unauthenticated requests', async () => {
    mockGetSession.mockResolvedValueOnce(null)
    const res = await POST(makeRequest({ wordCommits: 3 }))
    expect(res.status).toBe(401)
    expect(mockRecordAiMetricsDelta).not.toHaveBeenCalled()
  })

  it('strictly rejects payloads containing any word/text or unknown fields', async () => {
    for (const bad of [
      { wordCommits: 1, word: '你好' },
      { wordCommits: 1, text: 'secret' },
      { wordCommits: -1 },
      { wordCommits: 1.5 },
      { wordCommits: 99999 },
      {},
      [],
    ]) {
      const res = await POST(makeRequest(bad))
      expect(res.status).toBe(400)
    }
    expect(mockRecordAiMetricsDelta).not.toHaveBeenCalled()
  })

  it('records valid count-only deltas and normalizes totals safely', async () => {
    const res = await POST(makeRequest({
      wordCommits: 10,
      spaceWordCommits: 7,
      tabWordCommits: 2,
      aiShownCount: 5,
      aiAcceptedCount: 2,
      aiAcceptedTabCount: 2,
      aiAcceptedSpaceCount: 0,
      aiAcceptedOtherCount: 0,
      aiCorrectionShownCount: 1,
      aiCorrectionAcceptedCount: 1,
    }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, recorded: true })
    expect(mockRecordAiMetricsDelta).toHaveBeenCalledWith(7, {
      wordCommits: 10,
      spaceWordCommits: 7,
      tabWordCommits: 2,
      aiShownCount: 5,
      aiAcceptedCount: 2,
      aiAcceptedTabCount: 2,
      aiAcceptedSpaceCount: 0,
      aiAcceptedOtherCount: 0,
      aiCorrectionShownCount: 1,
      aiCorrectionAcceptedCount: 1,
    })
  })

  it('skips DB writes cleanly when all counters are zero', async () => {
    const res = await POST(makeRequest({ wordCommits: 0, aiShownCount: 0 }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, recorded: false })
    expect(mockRecordAiMetricsDelta).not.toHaveBeenCalled()
  })
})
