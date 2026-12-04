import { describe, expect, it, vi } from 'vitest'
import { getSession } from '@/lib/auth'
import { GET } from './route'

const findUser = vi.hoisted(() => vi.fn())

vi.mock('@/lib/auth', () => ({ getSession: vi.fn() }))
vi.mock('@/lib/adminAuth', () => ({ checkIsAdmin: vi.fn().mockResolvedValue(true) }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: findUser },
    pullRequest: { count: vi.fn().mockResolvedValue(42) },
    sponsor: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}))

describe('GET /api/auth/me', () => {
  it('returns the current user with level, badges and contribution preference', async () => {
    const user = {
      id: 7, name: 'tester', nickname: null, email: null, status: 'ENABLE' as const,
      qqId: null, telegramId: null, createAt: new Date('2026-01-01'),
      roles: [{ id: 1, name: 'Manager', value: 'R:MANAGER' }], recordGithubContribution: false,
    }
    vi.mocked(getSession).mockResolvedValue({ id: user.id, name: user.name })
    findUser.mockResolvedValue(user)

    const response = await GET()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      ...user,
      createAt: user.createAt.toISOString(),
      level: { value: 3, name: '熟手', approvedCount: 42 },
      badges: [{ key: 'admin', name: '管理员' }],
    })
    expect(findUser).toHaveBeenCalledExactlyOnceWith({
      where: { id: user.id },
      select: expect.objectContaining({ recordGithubContribution: true }),
    })
  })
})
