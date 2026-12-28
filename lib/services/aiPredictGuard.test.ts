import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  checkIpSlidingWindowLimit,
  extractClientIp,
  resetPredictionGuardState,
} from './aiPredictGuard'

describe('extractClientIp', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    resetPredictionGuardState()
  })

  it('ignores spoofed x-vercel-forwarded-for when not running on Vercel', () => {
    vi.stubEnv('VERCEL', '')
    vi.stubEnv('TRUST_CLOUDFLARE_IP', '')

    const req = new Request('http://localhost/api/ai/predict', {
      headers: {
        'x-vercel-forwarded-for': '198.51.100.1',
        'x-real-ip': '203.0.113.10',
        'x-forwarded-for': '203.0.113.10',
      },
    })

    expect(extractClientIp(req)).toBe('203.0.113.10')
  })

  it('uses x-vercel-forwarded-for only when process.env.VERCEL === "1"', () => {
    vi.stubEnv('TRUST_CLOUDFLARE_IP', '')

    const req = new Request('http://localhost/api/ai/predict', {
      headers: {
        'x-vercel-forwarded-for': '198.51.100.2, 10.0.0.1',
        'x-real-ip': '203.0.113.10',
      },
    })

    for (const nonVercel of ['', '0', 'false']) {
      vi.stubEnv('VERCEL', nonVercel)
      expect(extractClientIp(req)).toBe('203.0.113.10')
    }

    vi.stubEnv('VERCEL', '1')
    expect(extractClientIp(req)).toBe('198.51.100.2')
  })

  it('uses cf-connecting-ip only when TRUST_CLOUDFLARE_IP=1', () => {
    const req = new Request('http://localhost/api/ai/predict', {
      headers: {
        'cf-connecting-ip': '198.51.100.9',
        'x-real-ip': '203.0.113.10',
      },
    })

    vi.stubEnv('TRUST_CLOUDFLARE_IP', '')
    expect(extractClientIp(req)).toBe('203.0.113.10')

    vi.stubEnv('TRUST_CLOUDFLARE_IP', '1')
    expect(extractClientIp(req)).toBe('198.51.100.9')
  })
  it('enforces per-namespace in-memory IP sliding window limits', () => {
    const t0 = 1_700_000_000_000
    expect(checkIpSlidingWindowLimit('ns', '203.0.113.1', { max: 2, windowMs: 60_000, now: t0 }).allowed).toBe(true)
    expect(checkIpSlidingWindowLimit('ns', '203.0.113.1', { max: 2, windowMs: 60_000, now: t0 + 100 }).allowed).toBe(true)
    const blocked = checkIpSlidingWindowLimit('ns', '203.0.113.1', { max: 2, windowMs: 60_000, now: t0 + 200 })
    expect(blocked.allowed).toBe(false)
    expect(blocked.retryAfterSec).toBe(60)
    // Different IP is unaffected.
    expect(checkIpSlidingWindowLimit('ns', '203.0.113.2', { max: 2, windowMs: 60_000, now: t0 + 200 }).allowed).toBe(true)
    // After window elapses, IP is allowed again.
    expect(checkIpSlidingWindowLimit('ns', '203.0.113.1', { max: 2, windowMs: 60_000, now: t0 + 60_001 }).allowed).toBe(true)
    // Empty/unknown IP must not share one bucket; always let through (like checkPreAuthIpGuard).
    for (let i = 0; i < 5; i++) {
      expect(checkIpSlidingWindowLimit('ns', '', { max: 2, windowMs: 60_000, now: t0 + i }).allowed).toBe(true)
    }
  })
})
