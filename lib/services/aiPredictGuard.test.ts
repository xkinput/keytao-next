import { afterEach, describe, expect, it, vi } from 'vitest'
import { extractClientIp } from './aiPredictGuard'

describe('extractClientIp', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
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

  it('uses x-vercel-forwarded-for only when process.env.VERCEL is set', () => {
    vi.stubEnv('VERCEL', '1')
    vi.stubEnv('TRUST_CLOUDFLARE_IP', '')

    const req = new Request('http://localhost/api/ai/predict', {
      headers: {
        'x-vercel-forwarded-for': '198.51.100.2, 10.0.0.1',
        'x-real-ip': '203.0.113.10',
      },
    })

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
})
