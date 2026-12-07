import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { SignJWT } from 'jose'

const { mockCompare, mockHash } = vi.hoisted(() => ({ mockCompare: vi.fn(), mockHash: vi.fn() }))

vi.mock('@/lib/rateLimit', () => ({
  checkRateLimit: vi.fn(),
}))
vi.mock('@/lib/sharedRateLimit', () => ({
  consumeRateLimit: vi.fn(),
  peekRateLimit: vi.fn(),
  resetRateLimit: vi.fn(),
}))

// Mock Prisma
vi.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: vi.fn(),
    apiKey: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      count: vi.fn(),
      delete: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
      updateManyAndReturn: vi.fn(),
    },
  },
}))

vi.mock('bcrypt', () => ({ default: { compare: mockCompare, hash: mockHash } }))
vi.mock('next/headers', () => ({ headers: vi.fn() }))

vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>()
  return { ...actual, getSession: vi.fn() }
})

const jwtSecret = 'api-key-lifecycle-test-secret'
vi.stubEnv('JWT_SECRET', jwtSecret)

const { prisma } = await import('@/lib/prisma')
const { headers } = await import('next/headers')
const { AuthInfrastructureError, getSession, signToken, verifyToken } = await import('@/lib/auth')
const { hashApiKey, verifyApiKey } = await import('@/lib/apiKeyAuth')
const { decryptApiKey, encryptApiKey } = await import('@/lib/apiKeySecrets')
const { checkRateLimit } = await import('@/lib/rateLimit')
const { consumeRateLimit, peekRateLimit, resetRateLimit } = await import('@/lib/sharedRateLimit')
const { signStepUpToken, verifyStepUpToken } = await import('@/lib/stepUp')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockPrisma = prisma as any
const mockHeaders = vi.mocked(headers)
const mockGetSession = vi.mocked(getSession)
const mockCheckRateLimit = vi.mocked(checkRateLimit)
const mockConsumeRateLimit = vi.mocked(consumeRateLimit)
const mockPeekRateLimit = vi.mocked(peekRateLimit)
const mockResetRateLimit = vi.mocked(resetRateLimit)
const stepUpUser = { id: 1, tokenVersion: 3 }

function fakeSession(id = 1, name = 'testuser') {
  mockGetSession.mockResolvedValue({ id, name, tv: stepUpUser.tokenVersion })
}

function fakeApiKey(key: string | null) {
  mockHeaders.mockResolvedValue({
    get: (name: string) => (name === 'x-api-key' ? key : null),
  } as unknown as Awaited<ReturnType<typeof headers>>)
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('JWT_SECRET', jwtSecret)
  vi.stubEnv('API_KEY_ENCRYPTION_KEY', 'a5'.repeat(32))
  mockCheckRateLimit.mockReturnValue({ allowed: true, retryAfterMs: 0 })
  mockConsumeRateLimit.mockResolvedValue({ allowed: true, retryAfterMs: 0, count: 1 })
  mockPeekRateLimit.mockResolvedValue({ allowed: true, retryAfterMs: 0, count: 0 })
  mockResetRateLimit.mockResolvedValue(undefined)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('step-up tokens', () => {
  it('accepts a signed token until its 60-second deadline', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const issuedAt = new Date('2026-01-01T00:00:00Z').getTime()
    vi.setSystemTime(issuedAt)
    const token = await signStepUpToken(stepUpUser)

    vi.setSystemTime(issuedAt + 59_999)
    expect(await verifyStepUpToken(token, stepUpUser)).toBeTruthy()
    vi.setSystemTime(issuedAt + 60_000)
    expect(await verifyStepUpToken(token, stepUpUser)).toBeFalsy()
  })

  it.each([
    { ...stepUpUser, id: 2 },
    { ...stepUpUser, tokenVersion: 4 },
  ])('rejects a signed token for mismatched session user %j', async sessionUser => {
    const token = await signStepUpToken(stepUpUser)
    expect(await verifyStepUpToken(token, sessionUser)).toBeFalsy()
  })

  it.each([
    { typ: 'session', audience: 'keytao-step-up', secret: jwtSecret, exp: '60s' },
    { typ: 'step-up', audience: 'other-audience', secret: jwtSecret, exp: '60s' },
    { typ: 'step-up', audience: 'keytao-step-up', secret: 'different-test-secret', exp: '60s' },
    { typ: 'step-up', audience: 'keytao-step-up', secret: jwtSecret, exp: undefined },
  ])('rejects a token with invalid type, audience, signature or missing expiration', async ({ typ, audience, secret, exp }) => {
    const grant = new SignJWT({ tv: stepUpUser.tokenVersion })
      .setProtectedHeader({ alg: 'HS256', typ })
      .setSubject(String(stepUpUser.id))
      .setAudience(audience)
    if (exp) grant.setExpirationTime(exp)

    const token = await grant.sign(new TextEncoder().encode(secret))
    expect(await verifyStepUpToken(token, stepUpUser)).toBeFalsy()
  })

  it('keeps step-up and session tokens mutually exclusive', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ status: 'ENABLE', tokenVersion: stepUpUser.tokenVersion })
    const sessionToken = await signToken({ id: stepUpUser.id, name: 'testuser', tv: stepUpUser.tokenVersion })
    const stepUpToken = await signStepUpToken(stepUpUser)

    expect(await verifyToken(sessionToken)).toMatchObject({ id: stepUpUser.id })
    expect(await verifyStepUpToken(sessionToken, stepUpUser)).toBeFalsy()
    expect(await verifyToken(stepUpToken)).toBeNull()
  })
})

describe('POST /api/auth/step-up', () => {
  async function requestStepUp(password: string) {
    const { POST } = await import('@/app/api/auth/step-up/route')
    return POST(new NextRequest('http://localhost/api/auth/step-up', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }))
  }

  it('authenticates the account password and issues a usable step-up token', async () => {
    fakeSession()
    mockPrisma.user.findUnique.mockResolvedValue({ status: 'ENABLE', password: 'password-hash', tokenVersion: stepUpUser.tokenVersion })
    mockCompare.mockResolvedValue(true)

    const response = await requestStepUp('current-password')

    expect(response.status).toBe(200)
    expect(mockCompare).toHaveBeenCalledExactlyOnceWith('current-password', 'password-hash')
    expect(mockConsumeRateLimit).toHaveBeenCalledExactlyOnceWith(`stepup:${stepUpUser.id}`, { limit: 10, windowMs: 15 * 60_000 })
    const body = await response.json()
    expect(body).toEqual({ stepUpToken: expect.any(String), expiresIn: 60 })
    expect(await verifyStepUpToken(body.stepUpToken, stepUpUser)).toBeTruthy()
  })

  it('rejects the wrong password without issuing a token', async () => {
    fakeSession()
    mockPrisma.user.findUnique.mockResolvedValue({ status: 'ENABLE', password: 'password-hash', tokenVersion: stepUpUser.tokenVersion })
    mockCompare.mockResolvedValue(false)

    const response = await requestStepUp('wrong-password')

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: '密码不正确' })
    expect(mockCompare).toHaveBeenCalledExactlyOnceWith('wrong-password', 'password-hash')
  })

  it('throttles by user ID before comparing the password', async () => {
    fakeSession()
    mockConsumeRateLimit.mockResolvedValue({ allowed: false, retryAfterMs: 250, count: 11 })

    const response = await requestStepUp('current-password')

    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('1')
    expect(mockConsumeRateLimit).toHaveBeenCalledExactlyOnceWith(`stepup:${stepUpUser.id}`, { limit: 10, windowMs: 15 * 60_000 })
    expect(mockCompare).not.toHaveBeenCalled()
  })

  it('fails closed with 503 and sanitized log metadata when shared rate limiting is unavailable', async () => {
    fakeSession()
    const limiterError = Object.assign(
      new Error('Limiter unavailable for "prod_db_user" postgres://prod_db_user:top_secret_pw@db.internal/keytao'),
      { name: 'PrismaClientKnownRequestError', code: 'P2010', meta: { code: '42P01' } },
    )
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockConsumeRateLimit.mockRejectedValueOnce(limiterError)

    try {
      const response = await requestStepUp('current-password')

      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ error: '服务暂时不可用，请稍后重试' })
      expect(consoleError).toHaveBeenCalledWith(
        'Step-up rate limit unavailable:',
        {
          route: '/api/auth/step-up',
          operation: 'consume_user_limit',
          error: { name: 'PrismaClientKnownRequestError', code: 'P2010', sqlState: '42P01' },
        },
      )
      const logged = JSON.stringify(consoleError.mock.calls)
      expect(logged).not.toContain('prod_db_user')
      expect(logged).not.toContain('top_secret_pw')
      expect(mockCompare).not.toHaveBeenCalled()
    } finally {
      consoleError.mockRestore()
    }
  })

  it('returns 503 JSON with sanitized log metadata when session verification hits a DB outage', async () => {
    const dbCause = Object.assign(
      new Error('password authentication failed for user "prod_db_user" secret_pw_456'),
      { name: 'DatabaseError', code: '28P01' },
    )
    mockGetSession.mockRejectedValueOnce(new AuthInfrastructureError('Authentication unavailable', { cause: dbCause }))
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const response = await requestStepUp('current-password')

      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ error: '服务暂时不可用，请稍后重试' })
      expect(consoleError).toHaveBeenCalledWith(
        'Step-up auth unavailable:',
        {
          route: '/api/auth/step-up',
          operation: 'get_session',
          error: { name: 'AuthInfrastructureError', code: '28P01' },
        },
      )
      const logged = JSON.stringify(consoleError.mock.calls)
      expect(logged).not.toContain('prod_db_user')
      expect(logged).not.toContain('secret_pw_456')
      expect(mockConsumeRateLimit).not.toHaveBeenCalled()
    } finally {
      consoleError.mockRestore()
    }
  })

  it('returns 500 JSON with sanitized log metadata when session lookup throws an unexpected error', async () => {
    const unexpectedError = Object.assign(
      new Error('unexpected db error for "secret_user" secret_token_789'),
      { name: 'Error', code: '08006' },
    )
    mockGetSession.mockRejectedValueOnce(unexpectedError)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const response = await requestStepUp('current-password')

      expect(response.status).toBe(500)
      expect(await response.json()).toEqual({ error: '服务内部异常，请稍后重试' })
      expect(consoleError).toHaveBeenCalledWith(
        'Step-up error:',
        {
          route: '/api/auth/step-up',
          error: { name: 'Error', code: '08006' },
        },
      )
      const logged = JSON.stringify(consoleError.mock.calls)
      expect(logged).not.toContain('secret_user')
      expect(logged).not.toContain('secret_token_789')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('returns a clear 500 internal error with sanitized log metadata when user lookup fails unexpectedly', async () => {
    const fakeErr = Object.assign(
      new Error('database failure for "sensitive_user" secret_pw_999'),
      { name: 'PrismaClientKnownRequestError', code: 'P2022' },
    )
    fakeSession()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockPrisma.user.findUnique.mockRejectedValueOnce(fakeErr)

    try {
      const response = await requestStepUp('current-password')

      expect(response.status).toBe(500)
      expect(await response.json()).toEqual({ error: '服务内部异常，请稍后重试' })
      expect(consoleError).toHaveBeenCalledWith(
        'Step-up error:',
        {
          route: '/api/auth/step-up',
          error: { name: 'PrismaClientKnownRequestError', code: 'P2022' },
        },
      )
      const logged = JSON.stringify(consoleError.mock.calls)
      expect(logged).not.toContain('sensitive_user')
      expect(logged).not.toContain('secret_pw_999')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('requires a session and limits the body to 2 KiB', async () => {
    mockGetSession.mockResolvedValue(null)
    expect((await requestStepUp('current-password')).status).toBe(401)

    fakeSession()
    expect((await requestStepUp('x'.repeat(2048))).status).toBe(413)
    expect(mockCompare).not.toHaveBeenCalled()
  })
})

// ─── GET /api/developer/keys ─────────────────────────────────────────────────

describe('GET /api/developer/keys', () => {
  it('returns lifecycle metadata without any key secrets', async () => {
    fakeSession()
    const createdAt = new Date('2026-01-01T00:00:00Z')
    mockPrisma.apiKey.findMany.mockResolvedValue([
      { id: 1, name: 'My Key', keyPrefix: 'kt_abc', enabled: false, disabledReason: 'inactive', createdAt, lastUsedAt: null, requestCount: 0 },
    ])

    const { GET } = await import('./route')
    const res = await GET()
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.keys).toHaveLength(1)
    expect(body.keys[0]).toMatchObject({
      name: 'My Key', enabled: false, disabledReason: 'inactive', createdAt: createdAt.toISOString(), lastUsedAt: null,
    })
    const { select } = mockPrisma.apiKey.findMany.mock.calls[0][0]
    expect(select).toMatchObject({ enabled: true, disabledReason: true, createdAt: true, lastUsedAt: true })
    for (const field of ['key', 'plaintextKey', 'encryptedKey', 'keyHash']) {
      expect(select).not.toHaveProperty(field)
      expect(body.keys[0]).not.toHaveProperty(field)
    }
  })

  it('returns 401 when not authenticated', async () => {
    mockGetSession.mockResolvedValue(null)
    const { GET } = await import('./route')
    const res = await GET()
    expect(res.status).toBe(401)
  })
})

// ─── POST /api/developer/keys ────────────────────────────────────────────────

describe('POST /api/developer/keys', () => {
  function postReq(body: unknown, token?: string) {
    return new NextRequest('http://localhost/api/developer/keys', {
      method: 'POST',
      headers: token === undefined ? undefined : { 'X-Step-Up-Token': token },
      body: JSON.stringify(body),
    })
  }

  it.each([undefined, 'invalid-token'])('requires valid step-up proof before creating (%s)', async token => {
    fakeSession()
    const { POST } = await import('./route')
    const res = await POST(postReq({ name: 'My Script' }, token))

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'step_up_required' })
    expect(mockPrisma.apiKey.create).not.toHaveBeenCalled()
  })

  it('creates a key with its hash and encrypted secret', async () => {
    fakeSession()
    mockPrisma.apiKey.count.mockResolvedValue(0)
    mockPrisma.apiKey.create.mockResolvedValue({
      id: 1, name: 'My Script', keyPrefix: 'kt_abcde', enabled: true,
      createdAt: new Date(), lastUsedAt: null, requestCount: 0,
    })

    const { POST } = await import('./route')
    const res = await POST(postReq({ name: 'My Script' }, await signStepUpToken(stepUpUser)))
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(body.key.name).toBe('My Script')
    expect(body.key.plaintextKey).toMatch(/^kt_[a-z0-9_-]{32}$/i)
    expect(body.key).not.toHaveProperty('encryptedKey')
    const { data } = mockPrisma.apiKey.create.mock.calls[0][0]
    expect(data).toMatchObject({ name: 'My Script', userId: 1, keyHash: hashApiKey(body.key.plaintextKey) })
    expect(data).not.toHaveProperty('plaintextKey')
    expect(decryptApiKey(data.encryptedKey, 1, data.keyHash)).toBe(body.key.plaintextKey)
  })

  it('does not create a hash-only key when encryption is unconfigured', async () => {
    fakeSession()
    mockPrisma.apiKey.count.mockResolvedValue(0)
    vi.stubEnv('API_KEY_ENCRYPTION_KEY', '')
    const { POST } = await import('./route')

    expect((await POST(postReq({ name: 'Missing encryption key' }, await signStepUpToken(stepUpUser)))).status).toBe(503)
    expect(mockPrisma.apiKey.create).not.toHaveBeenCalled()
  })

  it('rejects empty name', async () => {
    fakeSession()
    const { POST } = await import('./route')
    const res = await POST(postReq({ name: '   ' }, await signStepUpToken(stepUpUser)))
    expect(res.status).toBe(400)
    expect(mockPrisma.apiKey.create).not.toHaveBeenCalled()
  })

  it('enforces 5-key limit per user', async () => {
    fakeSession()
    mockPrisma.apiKey.count.mockResolvedValue(5)

    const { POST } = await import('./route')
    const res = await POST(postReq({ name: 'One More' }, await signStepUpToken(stepUpUser)))

    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('5')
    expect(mockPrisma.apiKey.create).not.toHaveBeenCalled()
  })

  it('returns 401 when not authenticated', async () => {
    mockGetSession.mockResolvedValue(null)
    const { POST } = await import('./route')
    const res = await POST(postReq({ name: 'Test' }))
    expect(res.status).toBe(401)
  })
})

describe('POST /api/developer/keys/[id]', () => {
  async function reveal(id = '1', token?: string) {
    const { POST } = await import('./[id]/route')
    const request = new NextRequest(`http://localhost/api/developer/keys/${id}`, {
      method: 'POST',
      headers: token === undefined ? undefined : { 'X-Step-Up-Token': token },
    })
    return POST(request, { params: Promise.resolve({ id }) })
  }

  it.each([undefined, 'invalid-token'])('requires valid step-up proof before revealing (%s)', async token => {
    fakeSession()
    const res = await reveal('1', token)

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'step_up_required' })
    expect(mockPrisma.apiKey.findUnique).not.toHaveBeenCalled()
  })

  it('reveals the same complete key repeatedly with no-store caching', async () => {
    fakeSession(42)
    const plaintextKey = 'kt_test_reveal'
    const keyHash = hashApiKey(plaintextKey)
    mockPrisma.apiKey.findUnique.mockResolvedValue({ keyHash, encryptedKey: encryptApiKey(plaintextKey, 42, keyHash) })
    const token = await signStepUpToken({ ...stepUpUser, id: 42 })

    for (const response of [await reveal('1', token), await reveal('1', token)]) {
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('private, no-store')
      expect(await response.json()).toEqual({ plaintextKey })
    }
    expect(mockPrisma.apiKey.findUnique).toHaveBeenCalledWith({
      where: { id: 1, userId: 42, enabled: true },
      select: { keyHash: true, encryptedKey: true },
    })
  })

  it('requires a session and a valid key ID', async () => {
    mockGetSession.mockResolvedValue(null)
    expect((await reveal()).status).toBe(401)
    fakeSession()
    expect((await reveal('1abc', await signStepUpToken(stepUpUser))).status).toBe(400)
    expect(mockPrisma.apiKey.findUnique).not.toHaveBeenCalled()
  })

  it('returns 404 when no enabled key belongs to the user', async () => {
    fakeSession()
    mockPrisma.apiKey.findUnique.mockResolvedValue(null)
    expect((await reveal('1', await signStepUpToken(stepUpUser))).status).toBe(404)
  })

  it('explains why a hash-only key is unavailable until its next authenticated use', async () => {
    fakeSession()
    mockPrisma.apiKey.findUnique.mockResolvedValue({ keyHash: 'legacy-hash', encryptedKey: null })
    const response = await reveal('1', await signStepUpToken(stepUpUser))
    expect(response.status).toBe(409)
    expect((await response.json()).error).toContain('成功调用一次 API')
  })

  it('cannot disclose ciphertext under a different record hash', async () => {
    fakeSession()
    mockPrisma.apiKey.findUnique.mockResolvedValue({
      keyHash: hashApiKey('kt_different'),
      encryptedKey: encryptApiKey('kt_test_value', 1, hashApiKey('kt_test_value')),
    })
    expect((await reveal('1', await signStepUpToken(stepUpUser))).status).toBe(503)
  })
})

describe('PATCH /api/developer/keys/[id]', () => {
  async function patch(enabled: unknown, token?: string) {
    const { PATCH } = await import('./[id]/route')
    const request = new NextRequest('http://localhost/api/developer/keys/1', {
      method: 'PATCH',
      headers: token === undefined ? undefined : { 'X-Step-Up-Token': token },
      body: JSON.stringify({ enabled }),
    })
    return PATCH(request, { params: Promise.resolve({ id: '1' }) })
  }

  it.each([undefined, 'invalid-token'])('requires valid step-up proof before enabling (%s)', async token => {
    fakeSession()
    const res = await patch(true, token)

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'step_up_required' })
    expect(mockPrisma.apiKey.updateMany).not.toHaveBeenCalled()
  })

  it('re-enables an owned key and restarts its inactivity period', async () => {
    fakeSession()
    mockPrisma.apiKey.updateMany.mockResolvedValue({ count: 1 })
    vi.useFakeTimers({ toFake: ['Date'] })
    const enabledAt = new Date('2026-01-01T00:00:00Z')
    vi.setSystemTime(enabledAt)

    expect((await patch(true, await signStepUpToken(stepUpUser))).status).toBe(200)
    expect(mockPrisma.apiKey.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: 1, userId: stepUpUser.id },
      data: { enabled: true, enabledAt, disabledReason: null },
    })
  })

  it('manually disables an owned key without step-up', async () => {
    fakeSession()
    mockPrisma.apiKey.updateMany.mockResolvedValue({ count: 1 })

    expect((await patch(false)).status).toBe(200)
    expect(mockPrisma.apiKey.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: 1, userId: stepUpUser.id },
      data: { enabled: false, disabledReason: null },
    })
  })

  it('rejects mutations for non-owned keys and non-boolean input', async () => {
    fakeSession()
    expect((await patch('false')).status).toBe(400)
    expect(mockPrisma.apiKey.updateMany).not.toHaveBeenCalled()

    mockPrisma.apiKey.updateMany.mockResolvedValue({ count: 0 })
    expect((await patch(true, await signStepUpToken(stepUpUser))).status).toBe(404)
  })
})

describe('API key inactivity', () => {
  const now = new Date('2026-04-02T00:00:00Z')
  const old = new Date('2026-01-01T00:00:00Z')
  const inactiveKey = {
    id: 4, userId: 42, enabled: true, encryptedKey: 'ciphertext', user: { status: 'ENABLE' },
    createdAt: old, lastUsedAt: null, enabledAt: null,
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)
    fakeApiKey('kt_test_inactive_key')
  })

  it('disables a 91-day-old unused key and returns the inactivity error', async () => {
    mockPrisma.apiKey.findUnique.mockResolvedValue(inactiveKey)
    mockPrisma.apiKey.updateMany.mockResolvedValue({ count: 1 })

    const auth = await verifyApiKey()

    expect(auth.success).toBe(false)
    if (auth.success) throw new Error('Expected the inactive key to be rejected')
    expect(auth.response.status).toBe(401)
    expect(await auth.response.json()).toEqual({ error: 'API Key 因 90 天未使用已停用，请在开发者页面重新启用' })
    expect(mockPrisma.apiKey.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: inactiveKey.id, enabled: true },
      data: { enabled: false, disabledReason: 'inactive' },
    })
    expect(mockPrisma.apiKey.update).not.toHaveBeenCalled()
  })

  it('uses the fresh enabledAt when the last successful use is old', async () => {
    mockPrisma.apiKey.findUnique.mockResolvedValue({ ...inactiveKey, lastUsedAt: old, enabledAt: now })
    mockPrisma.apiKey.update.mockResolvedValue({})

    expect(await verifyApiKey()).toEqual({ success: true, ctx: { userId: 42, apiKeyId: 4 } })
    expect(mockPrisma.apiKey.updateMany).not.toHaveBeenCalled()
  })
})

describe('hash-only API key compatibility', () => {
  const plaintext = 'kt_test_legacy_key'
  const keyHash = hashApiKey(plaintext)
  const legacyKey = {
    id: 4, userId: 42, enabled: true, encryptedKey: null, user: { status: 'ENABLE' },
    createdAt: new Date(), lastUsedAt: null, enabledAt: null,
  }

  it('stores an encrypted copy on successful authentication with the original key', async () => {
    fakeApiKey(plaintext)
    mockPrisma.apiKey.findUnique.mockResolvedValue(legacyKey)
    mockPrisma.apiKey.update.mockResolvedValue({})

    expect(await verifyApiKey()).toEqual({ success: true, ctx: { userId: 42, apiKeyId: 4 } })
    expect(mockPrisma.apiKey.findUnique.mock.calls[0][0].where).toEqual({ keyHash })
    const { data } = mockPrisma.apiKey.update.mock.calls[0][0]
    expect(data.requestCount).toEqual({ increment: 1 })
    expect(decryptApiKey(data.encryptedKey, 42, keyHash)).toBe(plaintext)
  })

  it('continues accepting legacy keys without encryption configuration', async () => {
    vi.stubEnv('API_KEY_ENCRYPTION_KEY', '')
    fakeApiKey(plaintext)
    mockPrisma.apiKey.findUnique.mockResolvedValue(legacyKey)
    mockPrisma.apiKey.update.mockResolvedValue({})

    expect((await verifyApiKey()).success).toBe(true)
    expect(mockPrisma.apiKey.update.mock.calls[0][0].data).not.toHaveProperty('encryptedKey')
  })
})

describe('API keys during password change', () => {
  const transaction = {
    user: { updateManyAndReturn: vi.fn() },
    apiKey: { updateMany: vi.fn() },
  }

  async function changePassword() {
    const { POST } = await import('@/app/api/user/change-password/route')
    return POST(new NextRequest('http://localhost/api/user/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword: 'previous-password', newPassword: 'different-password' }),
    }))
  }

  beforeEach(() => {
    fakeSession()
    mockPrisma.user.findUnique.mockResolvedValue({ name: 'testuser', password: 'old-password-hash' })
    mockPrisma.$transaction.mockImplementation(async (
      execute: (tx: typeof transaction) => Promise<unknown>,
    ) => execute(transaction))
    mockCompare.mockResolvedValue(true)
    mockHash.mockResolvedValue('new-password-hash')
  })

  it('disables all enabled keys for the user in the successful password transaction', async () => {
    transaction.user.updateManyAndReturn.mockResolvedValue([
      { id: stepUpUser.id, name: 'testuser', tokenVersion: stepUpUser.tokenVersion + 1 },
    ])
    transaction.apiKey.updateMany.mockResolvedValue({ count: 2 })

    expect((await changePassword()).status).toBe(200)
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1)
    expect(transaction.user.updateManyAndReturn).toHaveBeenCalledTimes(1)
    expect(transaction.apiKey.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { userId: stepUpUser.id, enabled: true },
      data: { enabled: false, disabledReason: 'password_changed' },
    })
    expect(mockPrisma.apiKey.updateMany).not.toHaveBeenCalled()
  })

  it('keeps keys enabled when the password update loses its version check', async () => {
    transaction.user.updateManyAndReturn.mockResolvedValue([])

    expect((await changePassword()).status).toBe(401)
    expect(transaction.apiKey.updateMany).not.toHaveBeenCalled()
  })
})

// ─── DELETE /api/developer/keys/[id] ─────────────────────────────────────────

describe('DELETE /api/developer/keys/[id]', () => {
  function deleteReq(id: number) {
    return new NextRequest(`http://localhost/api/developer/keys/${id}`, { method: 'DELETE' })
  }

  it('deletes own key', async () => {
    fakeSession(1)
    mockPrisma.apiKey.findUnique.mockResolvedValue({ id: 1, userId: 1 } as never)
    mockPrisma.apiKey.delete.mockResolvedValue({} as never)

    const { DELETE } = await import('./[id]/route')
    const res = await DELETE(deleteReq(1), { params: Promise.resolve({ id: '1' }) })

    expect(res.status).toBe(200)
    expect(mockPrisma.apiKey.delete).toHaveBeenCalledWith({ where: { id: 1 } })
  })

  it("returns 404 for another user's key", async () => {
    fakeSession(1)
    mockPrisma.apiKey.findUnique.mockResolvedValue({ id: 2, userId: 99 } as never)

    const { DELETE } = await import('./[id]/route')
    const res = await DELETE(deleteReq(2), { params: Promise.resolve({ id: '2' }) })

    expect(res.status).toBe(404)
    expect(mockPrisma.apiKey.delete).not.toHaveBeenCalled()
  })

  it('returns 404 for non-existent key', async () => {
    fakeSession(1)
    mockPrisma.apiKey.findUnique.mockResolvedValue(null)

    const { DELETE } = await import('./[id]/route')
    const res = await DELETE(deleteReq(999), { params: Promise.resolve({ id: '999' }) })

    expect(res.status).toBe(404)
  })

  it('returns 401 when not authenticated', async () => {
    mockGetSession.mockResolvedValue(null)
    const { DELETE } = await import('./[id]/route')
    const res = await DELETE(deleteReq(1), { params: Promise.resolve({ id: '1' }) })
    expect(res.status).toBe(401)
  })
})

