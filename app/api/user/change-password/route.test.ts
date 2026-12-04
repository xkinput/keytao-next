import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from './route'

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  signToken: vi.fn(),
  consumeRateLimit: vi.fn(),
  peekRateLimit: vi.fn(),
  resetRateLimit: vi.fn(),
  findUnique: vi.fn(),
  updateManyAndReturn: vi.fn(),
  updateApiKeys: vi.fn(),
  compare: vi.fn(),
  hash: vi.fn(),
}))

vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: mocks.getSession,
  signToken: mocks.signToken,
}))
vi.mock('@/lib/sharedRateLimit', () => ({
  consumeRateLimit: mocks.consumeRateLimit,
  peekRateLimit: mocks.peekRateLimit,
  resetRateLimit: mocks.resetRateLimit,
}))
vi.mock('@/lib/prisma', () => {
  const transaction = {
    user: { updateManyAndReturn: mocks.updateManyAndReturn },
    apiKey: { updateMany: mocks.updateApiKeys },
  }
  return {
    prisma: {
      user: { findUnique: mocks.findUnique },
      $transaction: vi.fn((execute: (tx: typeof transaction) => Promise<unknown>) => execute(transaction)),
    },
  }
})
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
  mocks.consumeRateLimit.mockResolvedValue({ allowed: true, retryAfterMs: 0, count: 1 })
  mocks.peekRateLimit.mockResolvedValue({ allowed: true, retryAfterMs: 0, count: 0 })
  mocks.resetRateLimit.mockResolvedValue(undefined)
  mocks.findUnique.mockResolvedValue({ id: session.id, name: session.name, password: 'old-hash' })
  mocks.updateManyAndReturn.mockResolvedValue([{ id: session.id, name: session.name, tokenVersion: 4 }])
  mocks.updateApiKeys.mockResolvedValue({ count: 0 })
  mocks.compare.mockResolvedValue(true)
  mocks.hash.mockResolvedValue('new-hash')
  mocks.signToken.mockResolvedValue('new-token')
})

describe('change-password', () => {
  it.each([
    { dimension: 'user', limiter: mocks.peekRateLimit, count: 5 },
    { dimension: 'client IP', limiter: mocks.consumeRateLimit, count: 21 },
  ])('returns 429 for the $dimension limit before password verification', async ({ limiter, count }) => {
    limiter.mockResolvedValueOnce({ allowed: false, retryAfterMs: 1501, count })

    const response = await POST(request('Fresh-Pass-7', {
      'x-forwarded-for': '192.0.2.1, 192.0.2.2',
      'x-real-ip': '192.0.2.3',
    }))

    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('2')
    expect(await response.json()).toEqual({ error: '请求过于频繁', retryAfterMs: 1501 })
    expect(mocks.peekRateLimit).toHaveBeenCalledExactlyOnceWith('pwd:fail:42', { limit: 5, windowMs: 900_000 })
    expect(mocks.consumeRateLimit).toHaveBeenCalledExactlyOnceWith('pwd:ip:192.0.2.1', { limit: 20, windowMs: 900_000 })
    expect(mocks.compare).not.toHaveBeenCalled()
    expect(mocks.updateManyAndReturn).not.toHaveBeenCalled()
  })

  it.each([
    { dimension: 'user', limiter: mocks.peekRateLimit },
    { dimension: 'client IP', limiter: mocks.consumeRateLimit },
  ])('returns 503 when the $dimension limit check fails', async ({ limiter }) => {
    limiter.mockRejectedValueOnce(new Error('Rate limiter unavailable'))

    const response = await POST(request('Fresh-Pass-7'))

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: '服务器内部错误' })
    expect(mocks.compare).not.toHaveBeenCalled()
    expect(mocks.updateManyAndReturn).not.toHaveBeenCalled()
  })

  it('records a failed password without resetting the failure bucket', async () => {
    mocks.compare.mockResolvedValueOnce(false)

    const response = await POST(request('Fresh-Pass-7'))

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: '当前密码不正确' })
    expect(mocks.consumeRateLimit).toHaveBeenNthCalledWith(2, 'pwd:fail:42', { limit: 5, windowMs: 900_000 })
    expect(mocks.resetRateLimit).not.toHaveBeenCalled()
    expect(mocks.updateManyAndReturn).not.toHaveBeenCalled()
  })

  it('returns 429 when a concurrent failure filled the user bucket after the peek', async () => {
    mocks.peekRateLimit.mockResolvedValueOnce({ allowed: true, retryAfterMs: 0, count: 4 })
    mocks.compare.mockResolvedValueOnce(false)
    mocks.consumeRateLimit.mockResolvedValueOnce({ allowed: true, retryAfterMs: 0, count: 1 })
      .mockResolvedValueOnce({ allowed: false, retryAfterMs: 1501, count: 6 })

    const response = await POST(request('Fresh-Pass-7'))

    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('2')
    expect(mocks.updateManyAndReturn).not.toHaveBeenCalled()
  })

  it('returns 503 when recording a failed password fails', async () => {
    mocks.compare.mockResolvedValueOnce(false)
    mocks.consumeRateLimit.mockResolvedValueOnce({ allowed: true, retryAfterMs: 0, count: 1 })
      .mockRejectedValueOnce(new Error('Rate limiter unavailable'))

    const response = await POST(request('Fresh-Pass-7'))

    expect(response.status).toBe(503)
    expect(mocks.updateManyAndReturn).not.toHaveBeenCalled()
  })

  it('returns 503 before changing the password if the failure bucket cannot be reset', async () => {
    mocks.resetRateLimit.mockRejectedValueOnce(new Error('Rate limiter unavailable'))

    const response = await POST(request('Fresh-Pass-7'))

    expect(response.status).toBe(503)
    expect(mocks.updateManyAndReturn).not.toHaveBeenCalled()
    expect(mocks.signToken).not.toHaveBeenCalled()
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
    expect(mocks.peekRateLimit).toHaveBeenCalledExactlyOnceWith('pwd:fail:42', { limit: 5, windowMs: 900_000 })
    expect(mocks.consumeRateLimit).toHaveBeenCalledExactlyOnceWith('pwd:ip:192.0.2.1', { limit: 20, windowMs: 900_000 })
    expect(mocks.resetRateLimit).toHaveBeenCalledExactlyOnceWith('pwd:fail:42')
    expect(mocks.compare).toHaveBeenCalledWith('L3gacy', 'old-hash')
    expect(mocks.updateApiKeys).toHaveBeenCalledExactlyOnceWith({
      where: { userId: session.id, enabled: true },
      data: { enabled: false, disabledReason: 'password_changed' },
    })
    expect(mocks.signToken).toHaveBeenCalledWith({ id: 42, name: session.name, tv: 4 }, session.jti)
  })
})
