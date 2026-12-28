import { describe, expect, it } from 'vitest'
import { CLAIM_TOKEN_TTL_MS, openPredictionClaim, sealPredictionClaim } from './aiPredictClaim'

describe('aiPredictClaim', () => {
  const items = [
    { text: '继续加油', kind: 'phrase' as const },
    { text: '好的', kind: 'word' as const },
  ]

  it('seals items as opaque ciphertext and opens them for the owning user before expiry', () => {
    const now = 1_700_000_000_000
    const token = sealPredictionClaim({ userId: 42, jti: 'claim-nonce-1234', items, nowMs: now })
    expect(token).not.toContain('继续加油')
    expect(Buffer.from(token, 'base64url').toString('utf8')).not.toContain('继续加油')

    const opened = openPredictionClaim(token, 42, now + CLAIM_TOKEN_TTL_MS - 1)
    expect(opened).toEqual({ jti: 'claim-nonce-1234', items })
  })

  it('preserves an optional uncharged windowStart across seal and open', () => {
    const now = 1_700_000_000_000
    const windowStart = new Date('2026-12-27T16:00:00.000Z')
    const token = sealPredictionClaim({ userId: 42, jti: 'claim-nonce-window', items, nowMs: now, windowStart })

    const opened = openPredictionClaim(token, 42, now + CLAIM_TOKEN_TTL_MS - 1)
    expect(opened).toEqual({ jti: 'claim-nonce-window', items, windowStart })

    const globalWindowStart = new Date('2026-12-28T16:00:00.000Z')
    const splitToken = sealPredictionClaim({
      userId: 42,
      jti: 'claim-nonce-split',
      items,
      nowMs: now,
      windowStart,
      globalWindowStart,
    })
    expect(openPredictionClaim(splitToken, 42, now + CLAIM_TOKEN_TTL_MS - 1)).toEqual({
      jti: 'claim-nonce-split',
      items,
      windowStart,
      globalWindowStart,
    })
  })

  it('rejects expired, cross-user, tampered, and malformed claim tokens', () => {
    const now = 1_700_000_000_000
    const token = sealPredictionClaim({ userId: 42, jti: 'claim-nonce-5678', items, nowMs: now })

    expect(openPredictionClaim(token, 42, now + CLAIM_TOKEN_TTL_MS + 1)).toBeNull()
    expect(openPredictionClaim(token, 99, now + 100)).toBeNull()

    const tampered = token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA')
    expect(openPredictionClaim(tampered, 42, now + 100)).toBeNull()
    expect(openPredictionClaim('not!valid!token', 42, now + 100)).toBeNull()
    expect(openPredictionClaim('', 42, now + 100)).toBeNull()
  })
})
