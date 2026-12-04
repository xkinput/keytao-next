import { NextRequest } from 'next/server'
import { beforeEach, expect, it, vi } from 'vitest'
import { POST } from './route'

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  consumeRateLimit: vi.fn(),
  findUser: vi.fn(),
  updateUser: vi.fn(),
}))

vi.mock('@/lib/auth', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/auth')>(),
  getSession: mocks.getSession,
}))
vi.mock('@/lib/prisma', () => ({
  prisma: { user: { findFirst: mocks.findUser, update: mocks.updateUser } },
}))
vi.mock('@/lib/sharedRateLimit', () => ({ consumeRateLimit: mocks.consumeRateLimit }))

const user = { id: 42, name: 'SampleUser', nickname: 'Sample user', email: null }

function updateProfile(payload: Record<string, unknown>) {
  return POST(new NextRequest('http://localhost/api/user/update-profile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getSession.mockResolvedValue({ id: user.id, name: user.name })
  mocks.consumeRateLimit.mockResolvedValue({ allowed: true, retryAfterMs: 0, count: 1 })
  mocks.findUser.mockResolvedValue(null)
  mocks.updateUser.mockResolvedValue(user)
})

it('rejects profile bodies above 4 KiB before updating the user', async () => {
  expect((await updateProfile({ extra: 'x'.repeat(4 * 1024) })).status).toBe(413)
  expect(mocks.updateUser).not.toHaveBeenCalled()
})

it.each([
  { label: 'a trailing newline', nickname: 'Sample user\n' },
  { label: 'a control character', nickname: 'Sample\u0085user' },
  { label: 'an angle bracket', nickname: 'Sample >user' },
])('rejects a profile nickname with $label', async ({ nickname }) => {
  expect((await updateProfile({ nickname })).status).toBe(400)
  expect(mocks.updateUser).not.toHaveBeenCalled()
})

it('rate limits profile updates by user and returns Retry-After', async () => {
  mocks.consumeRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterMs: 900, count: 21 })
  const response = await updateProfile({ nickname: user.nickname, email: 'sample@example.test' })
  expect(response.status).toBe(429)
  expect(response.headers.get('Retry-After')).toBe('1')
  expect(await response.json()).toEqual({ error: '请求过于频繁', retryAfterMs: 900 })
  expect(mocks.consumeRateLimit).toHaveBeenCalledExactlyOnceWith('profile:42', { limit: 20, windowMs: 3_600_000 })
  expect(mocks.findUser).not.toHaveBeenCalled()
  expect(mocks.updateUser).not.toHaveBeenCalled()
})

it('returns 503 without updating the profile when the limiter fails', async () => {
  mocks.consumeRateLimit.mockRejectedValueOnce(new Error('Rate limiter unavailable'))
  const response = await updateProfile({ nickname: user.nickname, email: 'sample@example.test' })
  expect(response.status).toBe(503)
  expect(await response.json()).toEqual({ error: '服务器内部错误' })
  expect(mocks.findUser).not.toHaveBeenCalled()
  expect(mocks.updateUser).not.toHaveBeenCalled()
})

it('trims a valid nickname and preserves the profile response shape', async () => {
  const response = await updateProfile({ nickname: ` ${user.nickname} ` })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ message: '资料更新成功', user })
  expect(mocks.updateUser).toHaveBeenCalledWith(expect.objectContaining({
    where: { id: user.id },
    data: { nickname: user.nickname, email: null },
  }))
})

it.each([false, true])('persists the GitHub contribution setting %s without updating other fields', async (recordGithubContribution) => {
  const updatedUser = { ...user, recordGithubContribution }
  mocks.updateUser.mockResolvedValueOnce(updatedUser)

  const response = await updateProfile({ recordGithubContribution })

  expect(response.status).toBe(200)
  expect(mocks.updateUser).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    where: { id: user.id },
    data: { recordGithubContribution },
    select: expect.objectContaining({ recordGithubContribution: true }),
  }))
  expect(await response.json()).toEqual({ message: '资料更新成功', user: updatedUser })
})

it.each(['false', 0, null])('rejects a non-boolean GitHub contribution setting %j', async (recordGithubContribution) => {
  expect((await updateProfile({ recordGithubContribution })).status).toBe(400)
  expect(mocks.updateUser).not.toHaveBeenCalled()
})
