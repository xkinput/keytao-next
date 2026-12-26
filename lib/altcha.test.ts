import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { solveChallenge } from 'altcha-lib/v1'
import { createAltchaChallenge, verifyAltchaPayload } from './altcha'

const usedKeys = vi.hoisted(() => new Set<string>())
const queryRaw = vi.hoisted(() => vi.fn())

vi.mock('@/lib/prisma', () => ({
  prisma: {
    $queryRaw: queryRaw,
  },
}))

beforeEach(() => {
  usedKeys.clear()
  vi.unstubAllEnvs()
  vi.stubEnv('ALTCHA_HMAC_KEY', 'test-altcha-secret-key-32-chars!!')
  queryRaw.mockReset().mockImplementation(async (_strings: TemplateStringsArray, key: string) => {
    if (usedKeys.has(key)) return []
    usedKeys.add(key)
    return [{ key }]
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function solveValidPayload(maxNumber?: number) {
  const challenge = await createAltchaChallenge(maxNumber)
  const solution = await solveChallenge(
    challenge.challenge,
    challenge.salt,
    challenge.algorithm,
    challenge.maxnumber ?? 20_000,
  ).promise
  if (!solution) throw new Error('Failed to solve challenge in test')
  return {
    challenge,
    encoded: Buffer.from(JSON.stringify({
      algorithm: challenge.algorithm,
      challenge: challenge.challenge,
      number: solution.number,
      salt: challenge.salt,
      signature: challenge.signature,
    })).toString('base64'),
  }
}

describe('ALTCHA server verification', () => {
  it('accepts a freshly solved challenge once and rejects replay', async () => {
    const { encoded } = await solveValidPayload()

    expect(await verifyAltchaPayload(encoded)).toEqual({ ok: true })
    expect(await verifyAltchaPayload(encoded)).toEqual({
      ok: false,
      error: '安全验证已使用，请重新验证',
    })
  })

  it('rejects missing, malformed, and tampered payloads', async () => {
    expect(await verifyAltchaPayload('')).toEqual({ ok: false, error: '请先完成人机安全验证' })
    expect(await verifyAltchaPayload('not-valid-base64!')).toEqual({
      ok: false,
      error: '人机安全验证数据无效，请重试',
    })

    const { challenge } = await solveValidPayload(1_000)
    const tampered = Buffer.from(JSON.stringify({
      algorithm: challenge.algorithm,
      challenge: challenge.challenge,
      number: 9999999,
      salt: challenge.salt,
      signature: challenge.signature,
    })).toString('base64')
    expect(await verifyAltchaPayload(tampered)).toEqual({
      ok: false,
      error: '人机安全验证未通过或已过期，请重试',
    })
  })

  it('rejects expired challenges', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-27T00:00:00Z'))
    const { encoded } = await solveValidPayload(1_000)

    vi.setSystemTime(new Date('2026-12-27T00:06:00Z'))
    expect(await verifyAltchaPayload(encoded)).toEqual({
      ok: false,
      error: '人机安全验证未通过或已过期，请重试',
    })
  })

  it('allows explicit bypass only when ALTCHA_ENABLED=0', async () => {
    vi.stubEnv('ALTCHA_ENABLED', '0')
    expect(await verifyAltchaPayload(undefined)).toEqual({ ok: true })
  })
})
