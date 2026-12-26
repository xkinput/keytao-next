import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  compare: vi.fn(),
  compareSync: vi.fn(),
  signToken: vi.fn(),
  checkRateLimit: vi.fn(),
  consumeRateLimit: vi.fn(),
  peekRateLimit: vi.fn(),
  resetRateLimit: vi.fn(),
  getUserLevelAndBadges: vi.fn(),
  verifyAltchaPayload: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: { user: { findFirst: mocks.findFirst } } }))
vi.mock('@/lib/auth', () => ({ signToken: mocks.signToken }))
vi.mock('@/lib/rateLimit', () => ({ checkRateLimit: mocks.checkRateLimit }))
vi.mock('@/lib/sharedRateLimit', () => ({
  consumeRateLimit: mocks.consumeRateLimit,
  peekRateLimit: mocks.peekRateLimit,
  resetRateLimit: mocks.resetRateLimit,
}))
vi.mock('@/lib/altcha', () => ({ verifyAltchaPayload: mocks.verifyAltchaPayload }))
vi.mock('@/lib/userBadges', () => ({ getUserLevelAndBadges: mocks.getUserLevelAndBadges }))
vi.mock('bcrypt', () => ({ compare: mocks.compare, compareSync: mocks.compareSync }))

const account = {
  id: 42, name: 'Legacy User', nickname: 'Legacy', email: null, roles: [],
  password: 'stored-hash', status: 'ENABLE', tokenVersion: 2,
}
const ipKey = 'login:ip:192.0.2.1'
const ipLimit = { limit: 30, windowMs: 10 * 60 * 1000 }
const accountKey = `login:fail:${account.name}`
const accountLimit = { limit: 10, windowMs: 15 * 60 * 1000 }
const unavailable = Object.assign(
  new Error('Limiter database unavailable for "prod_db_user" postgres://prod_db_user:top_secret_pw@db.internal/keytao'),
  { name: 'PrismaClientKnownRequestError', code: 'P2010', meta: { code: '42P01' } },
)

function login(body: unknown = { name: account.name, password: 'abc123' }) {
  return POST(new NextRequest('http://localhost/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '192.0.2.1, 192.0.2.2' },
    body: JSON.stringify(body),
  }))
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.compare.mockResolvedValue(false)
  mocks.compareSync.mockReturnValue(false)
  mocks.signToken.mockResolvedValue('session-token')
  mocks.checkRateLimit.mockReturnValue({ allowed: true, retryAfterMs: 0 })
  mocks.consumeRateLimit.mockResolvedValue({ allowed: true, retryAfterMs: 0, count: 1 })
  mocks.peekRateLimit.mockResolvedValue({ allowed: true, retryAfterMs: 0, count: 0 })
  mocks.resetRateLimit.mockResolvedValue(undefined)
  mocks.getUserLevelAndBadges.mockResolvedValue({ level: { value: 1, name: '新手', approvedCount: 0 }, badges: [] })
  mocks.verifyAltchaPayload.mockResolvedValue({ ok: true })
})

describe('login', () => {
  it.each([
    ['unknown account', null],
    ['account without a password', { ...account, password: null }],
    ['enabled account', account],
    ['disabled account', { ...account, status: 'DISABLE' }],
  ] as const)('checks the password before returning generic credentials errors for %s', async (_label, user) => {
    mocks.findFirst.mockResolvedValue(user)

    const response = await login()

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: '用户名或密码错误' })
    expect(mocks.compare).toHaveBeenCalledExactlyOnceWith(
      'abc123',
      user?.password ?? expect.stringMatching(/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/),
    )
    expect(mocks.compareSync).not.toHaveBeenCalled()
    expect(mocks.signToken).not.toHaveBeenCalled()
    expect(mocks.consumeRateLimit.mock.calls).toEqual([[ipKey, ipLimit], [accountKey, accountLimit]])
    expect(mocks.resetRateLimit).not.toHaveBeenCalled()
    expect(mocks.getUserLevelAndBadges).not.toHaveBeenCalled()
  })

  it('rejects a missing account even when the dummy comparison succeeds', async () => {
    mocks.findFirst.mockResolvedValue(null)
    mocks.compare.mockResolvedValue(true)

    expect((await login()).status).toBe(401)
    expect(mocks.signToken).not.toHaveBeenCalled()
  })

  it('reports a disabled account after the password matches', async () => {
    mocks.findFirst.mockResolvedValue({ ...account, status: 'DISABLE' })
    mocks.compare.mockResolvedValue(true)

    const response = await login()

    expect(mocks.compare).toHaveBeenCalledExactlyOnceWith('abc123', account.password)
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: '账号已被禁用' })
    expect(mocks.signToken).not.toHaveBeenCalled()
    expect(mocks.consumeRateLimit).toHaveBeenCalledExactlyOnceWith(ipKey, ipLimit)
    expect(mocks.resetRateLimit).not.toHaveBeenCalled()
  })

  it('keeps exact legacy usernames and six-character passwords usable', async () => {
    mocks.findFirst.mockResolvedValue(account)
    mocks.compare.mockResolvedValue(true)
    mocks.compareSync.mockReturnValue(true)
    const level = { value: 3, name: '熟手', approvedCount: 42 }
    const badges = [{ key: 'sponsor', name: '赞助者' }]
    mocks.getUserLevelAndBadges.mockResolvedValue({ level, badges })

    const response = await login()

    expect(response.status).toBe(200)
    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: { name: { in: [account.name] } }, include: { roles: true },
    })
    expect(mocks.getUserLevelAndBadges).toHaveBeenCalledExactlyOnceWith(account.id)
    expect(await response.json()).toEqual({
      user: { id: 42, name: account.name, nickname: account.nickname, email: null, roles: [], level, badges },
      token: 'session-token',
    })
    expect(mocks.consumeRateLimit).toHaveBeenCalledExactlyOnceWith(ipKey, ipLimit)
    expect(mocks.resetRateLimit).toHaveBeenCalledExactlyOnceWith(accountKey)
    expect(mocks.resetRateLimit).toHaveBeenCalledBefore(mocks.signToken)
  })

  it('limits IP attempts before parsing credentials', async () => {
    mocks.consumeRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterMs: 1501, count: 31 })

    const response = await login(null)

    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('2')
    expect(await response.json()).toEqual({ error: '请求过于频繁', retryAfterMs: 1501 })
    expect(mocks.consumeRateLimit).toHaveBeenCalledExactlyOnceWith(ipKey, ipLimit)
    expect(mocks.peekRateLimit).not.toHaveBeenCalled()
  })

  it('counts attempts rejected by the existing IP burst guard', async () => {
    mocks.checkRateLimit.mockReturnValueOnce({ allowed: false, retryAfterMs: 850 })

    const response = await login()

    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('1')
    expect(mocks.checkRateLimit).toHaveBeenCalledExactlyOnceWith('auth:login:192.0.2.1')
    expect(mocks.consumeRateLimit).toHaveBeenCalledExactlyOnceWith(ipKey, ipLimit)
    expect(mocks.compare).not.toHaveBeenCalled()
  })

  it('blocks the normalized account at ten failures before checking the password', async () => {
    mocks.peekRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterMs: 2301, count: 10 })

    const response = await login({ name: ' Ｌｅｇａｃｙ Ｕｓｅｒ ', password: 'abc123' })

    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('3')
    expect(await response.json()).toEqual({ error: '用户名或密码错误' })
    expect(mocks.peekRateLimit).toHaveBeenCalledExactlyOnceWith(accountKey, accountLimit)
    expect(mocks.compare).not.toHaveBeenCalled()
    expect(mocks.consumeRateLimit).toHaveBeenCalledExactlyOnceWith(ipKey, ipLimit)
    expect(mocks.resetRateLimit).not.toHaveBeenCalled()
  })

  it('returns a generic 429 if a concurrent password failure has exhausted the account limit', async () => {
    mocks.findFirst.mockResolvedValue(account)
    mocks.consumeRateLimit.mockResolvedValueOnce({ allowed: true, retryAfterMs: 0, count: 1 })
      .mockResolvedValueOnce({ allowed: false, retryAfterMs: 1001, count: 11 })

    const response = await login()

    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('2')
    expect(await response.json()).toEqual({ error: '用户名或密码错误' })
    expect(mocks.peekRateLimit).toHaveBeenCalledBefore(mocks.compare)
  })

  it.each([
    ['IP consumption', 'consume_ip_limit', () => mocks.consumeRateLimit.mockRejectedValueOnce(unavailable)],
    ['account peek', 'peek_account_limit', () => mocks.peekRateLimit.mockRejectedValueOnce(unavailable)],
    ['failure consumption', 'consume_account_limit', () => mocks.consumeRateLimit.mockResolvedValueOnce({ allowed: true, retryAfterMs: 0, count: 1 })
      .mockRejectedValueOnce(unavailable)],
    ['account reset', 'reset_account_limit', () => {
      mocks.compare.mockResolvedValue(true)
      mocks.resetRateLimit.mockRejectedValueOnce(unavailable)
    }],
  ] as const)('fails closed with a clear 503 message and sanitized log metadata when %s fails', async (_operationLabel, operation, reject) => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.findFirst.mockResolvedValue(account)
    reject()

    try {
      const response = await login()

      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ error: '服务暂时不可用，请稍后重试' })
      expect(consoleError).toHaveBeenCalledWith(
        'Login rate limit unavailable:',
        {
          route: '/api/auth/login',
          operation,
          error: { name: 'PrismaClientKnownRequestError', code: 'P2010', sqlState: '42P01' },
        },
      )
      const logged = JSON.stringify(consoleError.mock.calls)
      expect(logged).not.toContain('prod_db_user')
      expect(logged).not.toContain('top_secret_pw')
      expect(mocks.signToken).not.toHaveBeenCalled()
      expect(mocks.getUserLevelAndBadges).not.toHaveBeenCalled()
    } finally {
      consoleError.mockRestore()
    }
  })

  it('returns a clear 500 internal error with sanitized log metadata on unexpected database failure', async () => {
    const dbError = Object.assign(
      new Error('database failure for user "sensitive_user" secret_pw_999'),
      { name: 'DatabaseError', code: '28P01' },
    )
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.findFirst.mockRejectedValueOnce(dbError)

    try {
      const response = await login()

      expect(response.status).toBe(500)
      expect(await response.json()).toEqual({ error: '服务内部异常，请稍后重试' })
      expect(consoleError).toHaveBeenCalledWith(
        'Login error:',
        {
          route: '/api/auth/login',
          error: { name: 'DatabaseError', code: '28P01' },
        },
      )
      const logged = JSON.stringify(consoleError.mock.calls)
      expect(logged).not.toContain('sensitive_user')
      expect(logged).not.toContain('secret_pw_999')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('rejects a JSON body over 4 KiB before looking up a user', async () => {
    const response = await login({ name: account.name, password: '字'.repeat(1500) })

    expect(response.status).toBe(413)
    expect(mocks.findFirst).not.toHaveBeenCalled()
  })

  it('rejects non-string credentials before looking up a user', async () => {
    const response = await login({ name: 42, password: 'abc123' })

    expect(response.status).toBe(400)
    expect(mocks.findFirst).not.toHaveBeenCalled()
  })

  it('enforces ALTCHA verification on browser login requests', async () => {
    mocks.verifyAltchaPayload.mockResolvedValueOnce({ ok: false, error: '请先完成人机安全验证' })

    const response = await POST(new NextRequest('http://localhost/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        origin: 'http://localhost:3000',
        'x-forwarded-for': '192.0.2.1',
      },
      body: JSON.stringify({ name: account.name, password: 'abc123' }),
    }))

    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: '请先完成人机安全验证' })
    expect(mocks.findFirst).not.toHaveBeenCalled()
  })
})
