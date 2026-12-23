import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as authorize } from './authorize/route'
import { POST as exchange } from './exchange/route'
import { GET as status } from './status/route'

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  findUser: vi.fn(),
  consumeRateLimit: vi.fn(),
  peekRateLimit: vi.fn(),
  getUserLevelAndBadges: vi.fn(),
}))

vi.mock('@/lib/auth', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/auth')>(),
  getSession: mocks.getSession,
}))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: mocks.findUser },
  },
}))
vi.mock('@/lib/sharedRateLimit', () => ({
  consumeRateLimit: mocks.consumeRateLimit,
  peekRateLimit: mocks.peekRateLimit,
}))
vi.mock('@/lib/userBadges', () => ({
  getUserLevelAndBadges: mocks.getUserLevelAndBadges,
}))

const verifier = 'a'.repeat(64)
const challenge = createHash('sha256').update(verifier, 'utf8').digest('base64url')
const state = 'state_token_1234567890'
const sampleUser = {
  id: 7,
  name: 'rea',
  nickname: 'Rea',
  email: 'rea@example.test',
  status: 'ENABLE',
  tokenVersion: 2,
  roles: [{ id: 1, name: 'Normal', value: 'R:NORMAL' }],
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getSession.mockResolvedValue({ id: 7, name: 'rea', tv: 2 })
  mocks.findUser.mockResolvedValue(sampleUser)
  mocks.getUserLevelAndBadges.mockResolvedValue({ level: null, badges: [] })
  mocks.consumeRateLimit.mockResolvedValue({ allowed: true, retryAfterMs: 0, count: 1 })
  mocks.peekRateLimit.mockResolvedValue({ allowed: true, retryAfterMs: 0, count: 0 })
})

describe('App PKCE system-browser login', () => {
  it('authorizes a 60s S256 code, exchanges it once with matching verifier, reports completion status, and blocks replay/wrong verifier', async () => {
    const authRes = await authorize(new Request('https://keytao.rea.ink/api/auth/app-pkce/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codeChallenge: challenge, state }),
    }))
    expect(authRes.status).toBe(200)
    const { code, callbackUrl, jti } = await authRes.json() as { code: string; callbackUrl: string; jti: string }
    expect(callbackUrl).toContain('keytao://ime/auth-callback?code=')
    expect(callbackUrl).toContain(`&state=${state}`)
    expect(jti).toMatch(/^[0-9a-f-]{36}$/i)

    // Before exchange completes, status reports completed: false
    const pendingStatus = await status(new Request(`https://keytao.rea.ink/api/auth/app-pkce/status?jti=${jti}`))
    expect(pendingStatus.status).toBe(200)
    expect(await pendingStatus.json()).toEqual({ completed: false })

    // Wrong verifier must fail 401
    const badRes = await exchange(new Request('https://keytao.rea.ink/api/auth/app-pkce/exchange', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, codeVerifier: 'b'.repeat(64) }),
    }))
    expect(badRes.status).toBe(401)

    // Matching verifier succeeds and records completion marker
    const okRes = await exchange(new Request('https://keytao.rea.ink/api/auth/app-pkce/exchange', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, codeVerifier: verifier }),
    }))
    expect(okRes.status).toBe(200)
    const body = await okRes.json() as { token: string; user: { id: number; name: string } }
    expect(body.token).toBeTruthy()
    expect(body.user).toMatchObject({ id: 7, name: 'rea' })
    expect(mocks.consumeRateLimit).toHaveBeenCalledWith(
      `auth:pkce:done:7:${jti}`,
      expect.objectContaining({ limit: 1, windowMs: 300_000 })
    )

    // After exchange completes, status reports completed: true
    mocks.peekRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterMs: 0, count: 1 })
    const doneStatus = await status(new Request(`https://keytao.rea.ink/api/auth/app-pkce/status?jti=${jti}`))
    expect(doneStatus.status).toBe(200)
    expect(await doneStatus.json()).toEqual({ completed: true })

    // Replaying the same authorization code fails 401 when single-use bucket rejects
    mocks.consumeRateLimit
      .mockResolvedValueOnce({ allowed: false, retryAfterMs: 120_000, count: 2 })
    const replayRes = await exchange(new Request('https://keytao.rea.ink/api/auth/app-pkce/exchange', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, codeVerifier: verifier }),
    }))
    expect(replayRes.status).toBe(401)
  })

  it('rejects invalid jti or unauthenticated status queries', async () => {
    const badJti = await status(new Request('https://keytao.rea.ink/api/auth/app-pkce/status?jti=not-a-uuid'))
    expect(badJti.status).toBe(400)

    mocks.getSession.mockResolvedValueOnce(null)
    const unauth = await status(new Request('https://keytao.rea.ink/api/auth/app-pkce/status?jti=00000000-0000-4000-8000-000000000000'))
    expect(unauth.status).toBe(401)
  })

  it('rejects cross-site authorize requests', async () => {
    const req = new Request('https://keytao.rea.ink/api/auth/app-pkce/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codeChallenge: challenge, state }),
    })
    Object.defineProperty(req, 'headers', {
      value: new Headers({ 'Content-Type': 'application/json', 'sec-fetch-site': 'cross-site' }),
    })
    const res = await authorize(req)
    expect(res.status).toBe(403)
  })
})
