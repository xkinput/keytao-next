import { NextRequest } from 'next/server'
import { beforeEach, expect, it, vi } from 'vitest'
import { POST } from './route'

const mocks = vi.hoisted(() => ({
  findUser: vi.fn(),
  findRole: vi.fn(),
  createUser: vi.fn(),
  consumeRateLimit: vi.fn(),
  verifyAltchaPayload: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findFirst: mocks.findUser, create: mocks.createUser },
    role: { findUnique: mocks.findRole },
  },
}))
vi.mock('@/lib/auth', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/auth')>(),
  signToken: vi.fn().mockResolvedValue('test-token'),
}))
vi.mock('@/lib/sharedRateLimit', () => ({ consumeRateLimit: mocks.consumeRateLimit }))
vi.mock('@/lib/altcha', () => ({ verifyAltchaPayload: mocks.verifyAltchaPayload }))
vi.mock('bcrypt', () => ({ genSaltSync: vi.fn(() => 'test-salt'), hashSync: vi.fn(() => 'test-hash') }))

const registration = {
  name: 'SampleUser',
  nickname: 'Sample user',
  email: 'sample@example.test',
  password: 'Sample-Pass-42',
}

function register(fields: Record<string, unknown> = {}) {
  return POST(new NextRequest('http://localhost/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-real-ip': '192.0.2.1' },
    body: JSON.stringify({ ...registration, ...fields }),
  }))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.consumeRateLimit.mockReset().mockResolvedValue({ allowed: true, retryAfterMs: 0, count: 1 })
  mocks.verifyAltchaPayload.mockReset().mockResolvedValue({ ok: true })
  mocks.findUser.mockResolvedValue(null)
  mocks.findRole.mockResolvedValue({ id: 1 })
  mocks.createUser.mockResolvedValue({ id: 42, ...registration, tokenVersion: 0, roles: [] })
})

it('rejects registration when ALTCHA verification fails before user lookup', async () => {
  mocks.verifyAltchaPayload.mockResolvedValueOnce({ ok: false, error: '请先完成人机安全验证' })

  const response = await register()

  expect(response.status).toBe(403)
  expect(await response.json()).toEqual({ error: '请先完成人机安全验证' })
  expect(mocks.findUser).not.toHaveBeenCalled()
})

it('limits registration to three attempts per IP each hour and six per day', async () => {
  mocks.consumeRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterMs: 1501, count: 4 })

  const response = await register()

  expect(response.status).toBe(429)
  expect(response.headers.get('Retry-After')).toBe('2')
  expect(await response.json()).toEqual({ error: '请求过于频繁', retryAfterMs: 1501 })
  expect(mocks.consumeRateLimit).toHaveBeenCalledExactlyOnceWith('register:ip:192.0.2.1', {
    limit: 3, windowMs: 60 * 60 * 1000,
  })
  expect(mocks.findUser).not.toHaveBeenCalled()

  mocks.consumeRateLimit
    .mockResolvedValueOnce({ allowed: true, retryAfterMs: 0, count: 1 })
    .mockResolvedValueOnce({ allowed: false, retryAfterMs: 3600_000, count: 7 })
  const dailyResponse = await register()
  expect(dailyResponse.status).toBe(429)
  expect(mocks.findUser).not.toHaveBeenCalled()
})

it('fails closed with a clear 503 message and logs sanitized error metadata when the shared limiter is unavailable', async () => {
  const limiterError = Object.assign(
    new Error('FATAL: password authentication failed for user "prod_db_user" postgres://prod_db_user:top_secret_pw@db.internal/keytao'),
    { name: 'PrismaClientKnownRequestError', code: 'P2010', meta: { code: '42P01' } },
  )
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.consumeRateLimit.mockRejectedValueOnce(limiterError)

  try {
    const response = await register()

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: '服务暂时不可用，请稍后重试' })
    expect(consoleError).toHaveBeenCalledWith(
      'Register rate limit unavailable:',
      {
        route: '/api/auth/register',
        operation: 'consume_ip_limit',
        error: { name: 'PrismaClientKnownRequestError', code: 'P2010', sqlState: '42P01' },
      },
    )
    const logged = JSON.stringify(consoleError.mock.calls)
    expect(logged).not.toContain('prod_db_user')
    expect(logged).not.toContain('top_secret_pw')
    expect(mocks.findUser).not.toHaveBeenCalled()
  } finally {
    consoleError.mockRestore()
  }
})

it('returns a clear 500 internal error with sanitized log metadata when user creation throws unexpectedly', async () => {
  const dbError = Object.assign(
    new Error('column does not exist for user "sensitive_user" secret_token_123'),
    { name: 'PrismaClientKnownRequestError', code: 'P2022' },
  )
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.createUser.mockRejectedValueOnce(dbError)

  try {
    const response = await register()

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: '服务内部异常，请稍后重试' })
    expect(consoleError).toHaveBeenCalledWith(
      'Register error:',
      {
        route: '/api/auth/register',
        error: { name: 'PrismaClientKnownRequestError', code: 'P2022' },
      },
    )
    const logged = JSON.stringify(consoleError.mock.calls)
    expect(logged).not.toContain('sensitive_user')
    expect(logged).not.toContain('secret_token_123')
  } finally {
    consoleError.mockRestore()
  }
})

it('rejects registration bodies above 4 KiB before the user lookup', async () => {
  expect((await register({ extra: 'x'.repeat(4 * 1024) })).status).toBe(413)
  expect(mocks.findUser).not.toHaveBeenCalled()
})

it('uses the trimmed NFKC username for both lookup and creation', async () => {
  const name = 'Alice_用户-2'
  expect((await register({ name: ' Ａｌｉｃｅ＿用户－２ ', nickname: ' Sample user ' })).status).toBe(200)
  expect(mocks.findUser).toHaveBeenCalledWith({
    where: { OR: [{ name }, { email: { equals: registration.email, mode: 'insensitive' } }] },
  })
  expect(mocks.createUser).toHaveBeenCalledWith(expect.objectContaining({
    data: expect.objectContaining({ name, nickname: registration.nickname }),
  }))
})

it.each([
  { label: 'a one-character username', fields: { name: 'a' } },
  { label: 'a 33-character username', fields: { name: 'a'.repeat(33) } },
  { label: 'a username with whitespace', fields: { name: 'Sample User' } },
  { label: 'a username with punctuation', fields: { name: 'Sample.User' } },
  { label: 'a username with a control character', fields: { name: 'Sample\u0000User' } },
  { label: 'a username with Hangul filler U+115F', fields: { name: 'Sample\u115F' } },
  { label: 'a username with Hangul filler U+1160', fields: { name: 'Sample\u1160' } },
  { label: 'a username with Hangul filler U+3164', fields: { name: 'Sample\u3164' } },
  { label: 'a username with Hangul filler U+FFA0', fields: { name: 'Sample\uFFA0' } },
  { label: 'a 51-character nickname', fields: { nickname: 'n'.repeat(51) } },
  { label: 'a nickname with a line separator', fields: { nickname: 'Sample\u2028user' } },
  { label: 'a nickname with an angle bracket', fields: { nickname: 'Sample <user' } },
  { label: 'a 255-character email', fields: { email: `${'a'.repeat(242)}@example.test` } },
  { label: 'a seven-character password', fields: { password: 'Longer7' } },
  { label: 'a case-insensitive common password', fields: { password: 'AdMiN123' } },
  { label: 'a password equal to the normalized username', fields: { name: ' ＳampleUser ', password: 'SampleUser' } },
])('rejects $label before the user lookup', async ({ fields }) => {
  expect((await register(fields)).status).toBe(400)
  expect(mocks.findUser).not.toHaveBeenCalled()
})
