import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  compare: vi.fn(),
  compareSync: vi.fn(),
  signToken: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: { user: { findFirst: mocks.findFirst } } }))
vi.mock('@/lib/auth', () => ({ signToken: mocks.signToken }))
vi.mock('@/lib/rateLimit', () => ({ checkRateLimit: () => ({ allowed: true, retryAfterMs: 0 }) }))
vi.mock('bcrypt', () => ({ compare: mocks.compare, compareSync: mocks.compareSync }))

const account = {
  id: 42, name: 'Legacy User', nickname: 'Legacy', email: null, roles: [],
  password: 'stored-hash', status: 'ENABLE', tokenVersion: 2,
}

function login(body: unknown = { name: account.name, password: 'abc123' }) {
  return POST(new NextRequest('http://localhost/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }))
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.compare.mockResolvedValue(false)
  mocks.compareSync.mockReturnValue(false)
  mocks.signToken.mockResolvedValue('session-token')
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
  })

  it('keeps exact legacy usernames and six-character passwords usable', async () => {
    mocks.findFirst.mockResolvedValue(account)
    mocks.compare.mockResolvedValue(true)
    mocks.compareSync.mockReturnValue(true)

    const response = await login()

    expect(response.status).toBe(200)
    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: { name: { in: [account.name] } }, include: { roles: true },
    })
    expect(await response.json()).toMatchObject({ user: { id: 42 }, token: 'session-token' })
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
})
