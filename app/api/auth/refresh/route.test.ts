import { NextRequest } from 'next/server'
import { decodeJwt, SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  findUnique: vi.fn(),
  compare: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: { user: { findFirst: mocks.findFirst, findUnique: mocks.findUnique } },
}))
vi.mock('@/lib/rateLimit', () => ({
  checkRateLimit: () => ({ allowed: true, retryAfterMs: 0 }),
}))
vi.mock('@/lib/sharedRateLimit', () => ({
  consumeRateLimit: async () => ({ allowed: true, retryAfterMs: 0, count: 1 }),
  peekRateLimit: async () => ({ allowed: true, retryAfterMs: 0, count: 0 }),
  resetRateLimit: async () => undefined,
}))
vi.mock('@/lib/userBadges', () => ({
  getUserLevelAndBadges: async () => ({ level: { value: 1, name: '新手', approvedCount: 0 }, badges: [] }),
}))
vi.mock('bcrypt', () => ({ compare: mocks.compare }))

const testSecret = 'session-lifetime-test-secret'
vi.stubEnv('JWT_SECRET', testSecret)
const { verifyToken } = await import('@/lib/auth')
const { POST: login } = await import('../login/route')
const { POST: refresh } = await import('./route')

const day = 24 * 3600
const cap = 90 * day
const now = 1_800_000_000
const user = { id: 1, name: 'test', password: 'hash', tokenVersion: 2, status: 'ENABLE' }

function sessionToken(claims: Record<string, unknown>, exp = now + 7 * day) {
  return new SignJWT({ id: user.id, name: user.name, tv: user.tokenVersion, ...claims })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt(now - day)
    .setExpirationTime(exp)
    .sign(new TextEncoder().encode(testSecret))
}

function refreshToken(token: string) {
  return refresh(new NextRequest('http://localhost/api/auth/refresh', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token },
  }))
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now * 1000)
  mocks.findFirst.mockResolvedValue(user)
  mocks.findUnique.mockResolvedValue(user)
  mocks.compare.mockResolvedValue(true)
})

afterEach(() => vi.useRealTimers())

describe('absolute session lifetime', () => {
  it('sets auth_time when the user logs in with a password', async () => {
    const response = await login(new NextRequest('http://localhost/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ name: user.name, password: 'password' }),
    }))

    expect(response.status).toBe(200)
    expect(decodeJwt((await response.json()).token).auth_time).toBe(now)
  })

  it('preserves the password login time on refresh', async () => {
    const authTime = now - 12 * day
    const response = await refreshToken(await sessionToken({ auth_time: authTime }))

    expect(response.status).toBe(200)
    expect(decodeJwt((await response.json()).token).auth_time).toBe(authTime)
  })

  it('gives a legacy token a one-time login timestamp on refresh', async () => {
    const token = await sessionToken({})
    expect(await verifyToken(token)).not.toHaveProperty('auth_time')

    const response = await refreshToken(token)
    expect(response.status).toBe(200)
    const upgraded = (await response.json()).token
    expect(decodeJwt(upgraded).auth_time).toBe(now)

    vi.setSystemTime((now + day) * 1000)
    const refreshed = await refreshToken(upgraded)
    expect(refreshed.status).toBe(200)
    expect(decodeJwt((await refreshed.json()).token).auth_time).toBe(now)
  })

  it.each([
    { authTime: now - cap - 1, exp: now + day },
    { authTime: now - cap, exp: now },
  ])('requires reauthentication with auth_time=$authTime and exp=$exp', async ({ authTime, exp }) => {
    const response = await refreshToken(await sessionToken({ auth_time: authTime }, exp))

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'reauth_required' })
    expect(mocks.findUnique).not.toHaveBeenCalled()
  })

  it('rejects an over-age login even when the JWT has not expired', async () => {
    expect(await verifyToken(await sessionToken({ auth_time: now - cap - 1 }))).toBeNull()
    expect(mocks.findUnique).not.toHaveBeenCalled()
  })

  it.each([now + 301, 0, -1, now - 0.5, String(now), null])(
    'rejects an invalid or too-far future auth_time of %s',
    async authTime => {
      expect(await verifyToken(await sessionToken({ auth_time: authTime }))).toBeNull()
      expect(mocks.findUnique).not.toHaveBeenCalled()
    },
  )

  it('accepts 300 seconds of clock skew and clamps refreshed exp to the absolute deadline', async () => {
    expect(await verifyToken(await sessionToken({ auth_time: now + 300 })))
      .toMatchObject({ auth_time: now + 300 })

    const authTime = now - cap + day
    const response = await refreshToken(await sessionToken({ auth_time: authTime }))

    expect(response.status).toBe(200)
    expect(decodeJwt((await response.json()).token).exp).toBe(authTime + cap)
  })

  it('requires reauthentication if refresh reaches the cap during the account lookup', async () => {
    const token = await sessionToken({ auth_time: now - cap + 1 })
    mocks.findUnique.mockResolvedValueOnce(user).mockImplementationOnce(async () => {
      vi.setSystemTime((now + 1) * 1000)
      return user
    })

    const response = await refreshToken(token)

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'reauth_required' })
  })

  it('returns 503 and logs only sanitized error metadata when the database fails during refresh', async () => {
    const token = await sessionToken({ auth_time: now - day })
    const dbError = Object.assign(
      new Error('password authentication failed for user "prod_db_user" postgres://prod_db_user:top_secret_pw@db.internal/keytao'),
      { name: 'DatabaseError', code: '28P01' },
    )
    mocks.findUnique.mockRejectedValueOnce(dbError)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const response = await refreshToken(token)

      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ error: '服务暂时不可用，请稍后重试' })
      expect(consoleError).toHaveBeenCalledWith(
        'Refresh token error:',
        {
          route: '/api/auth/refresh',
          error: { name: 'AuthInfrastructureError', code: '28P01' },
        },
      )
      const logged = JSON.stringify(consoleError.mock.calls)
      expect(logged).not.toContain('prod_db_user')
      expect(logged).not.toContain('top_secret_pw')
    } finally {
      consoleError.mockRestore()
    }
  })
})
