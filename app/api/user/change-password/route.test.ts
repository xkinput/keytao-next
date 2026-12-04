import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from './route'

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  signToken: vi.fn(),
  checkRateLimit: vi.fn(),
  findUnique: vi.fn(),
  updateManyAndReturn: vi.fn(),
  compare: vi.fn(),
  hash: vi.fn(),
}))

vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: mocks.getSession,
  signToken: mocks.signToken,
}))
vi.mock('@/lib/rateLimit', () => ({ checkRateLimit: mocks.checkRateLimit }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: mocks.findUnique, updateManyAndReturn: mocks.updateManyAndReturn },
  },
}))
vi.mock('bcrypt', () => ({ default: { compare: mocks.compare, hash: mocks.hash } }))

const session = { id: 42, name: 'RiverTrail', tv: 3, jti: 'keytao-app-webview:fixture' }

function request(newPassword: string, headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/user/change-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ currentPassword: 'L3gacy', newPassword }),
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getSession.mockResolvedValue(session)
  mocks.checkRateLimit.mockReturnValue({ allowed: true, retryAfterMs: 0 })
  mocks.findUnique.mockResolvedValue({ id: session.id, name: session.name, password: 'old-hash' })
  mocks.updateManyAndReturn.mockResolvedValue([{ id: session.id, name: session.name, tokenVersion: 4 }])
  mocks.compare.mockResolvedValue(true)
  mocks.hash.mockResolvedValue('new-hash')
  mocks.signToken.mockResolvedValue('new-token')
})

describe('change-password', () => {
  it.each([
    { dimension: 'user', key: 'change-password:user:42' },
    { dimension: 'client IP', key: 'change-password:ip:192.0.2.1' },
  ])('returns 429 for the $dimension limit before password verification', async ({ key }) => {
    mocks.checkRateLimit.mockImplementation((candidate: string) => ({
      allowed: candidate !== key,
      retryAfterMs: candidate === key ? 1501 : 0,
    }))

    const response = await POST(request('Fresh-Pass-7', {
      'x-forwarded-for': '192.0.2.1, 192.0.2.2',
      'x-real-ip': '192.0.2.3',
    }))

    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('2')
    expect(mocks.checkRateLimit).toHaveBeenCalledWith(key)
    expect(mocks.compare).not.toHaveBeenCalled()
    expect(mocks.updateManyAndReturn).not.toHaveBeenCalled()
  })

  it.each([
    { reason: 'fewer than eight characters', password: 'Seven-7' },
    { reason: 'common password with mixed case', password: 'ILoveYou' },
    { reason: 'password matching the username', password: session.name },
  ])('rejects a new password for $reason', async ({ password }) => {
    const response = await POST(request(password))

    expect(response.status).toBe(400)
    expect(mocks.hash).not.toHaveBeenCalled()
    expect(mocks.updateManyAndReturn).not.toHaveBeenCalled()
  })

  it('accepts a six-character current password and rotates the WebView token', async () => {
    const response = await POST(request('Fresh-Pass-7', { 'x-real-ip': '192.0.2.1' }))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ message: '密码修改成功', token: 'new-token' })
    expect(mocks.checkRateLimit).toHaveBeenCalledWith('change-password:user:42')
    expect(mocks.checkRateLimit).toHaveBeenCalledWith('change-password:ip:192.0.2.1')
    expect(mocks.compare).toHaveBeenCalledWith('L3gacy', 'old-hash')
    expect(mocks.signToken).toHaveBeenCalledWith({ id: 42, name: session.name, tv: 4 }, session.jti)
  })
})
