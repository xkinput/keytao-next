import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET, POST } from './route'

const { getSession, findUser, findUsers, daily, group } = vi.hoisted(() => ({
  getSession: vi.fn(),
  findUser: vi.fn(),
  findUsers: vi.fn(),
  daily: vi.fn(),
  group: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ getSession }))
vi.mock('@/lib/prisma', () => ({
  prisma: { user: { findUnique: findUser, findMany: findUsers }, aiUsageDaily: { findMany: daily, groupBy: group } },
}))

const user = { id: 42, name: 'keytao', nickname: '键道', qqId: '1234', telegramId: '5678' }

function search(query: string) {
  return POST(new NextRequest('http://localhost/api/admin/users', {
    method: 'POST',
    body: JSON.stringify({ query }),
  }))
}

beforeEach(() => {
  vi.resetAllMocks()
  getSession.mockResolvedValue({ id: 1 })
  findUser.mockResolvedValue({ roles: [{ value: 'R:MANAGER' }] })
  findUsers.mockResolvedValue([user])
  daily.mockResolvedValue([])
  group.mockResolvedValue([])
})

describe('/api/admin/users', () => {
  it('returns platform bindings, the expired plan and usage for each member', async () => {
    findUsers.mockResolvedValueOnce([{
      ...user, roles: [], aiSubscription: {
        tier: 'lite', plan: { slug: 'lite_monthly', name: 'Lite' }, status: 'ACTIVE',
        startsAt: new Date('2025-01-01'), expiresAt: new Date('2025-02-01'), bonusPredictBalance: 5,
      },
    }])
    daily.mockResolvedValueOnce([{ userId: user.id, predictCount: 2, transformCount: 1 }])
    group.mockResolvedValueOnce([{ userId: user.id, _sum: { predictCount: 7, transformCount: 3 } }])
      .mockResolvedValueOnce([{ userId: user.id, _sum: {
        predictCount: 10, transformCount: 5, predictPromptTokens: 20, predictCompletionTokens: 10,
        transformPromptTokens: 15, transformCompletionTokens: 5,
      } }])
    const response = await GET()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ users: [{
      ...user,
      subscription: { tier: 'lite', planSlug: 'lite_monthly', status: 'EXPIRED', bonusPredictBalance: 5 },
      aiUsage: { todayPredict: 2, todayTransform: 1, monthPredict: 7, monthTransform: 3, totalPredict: 10, totalTransform: 5, totalTokens: 50 },
    }] })
    expect(findUsers).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({ qqId: true, telegramId: true }),
    }))
  })

  it('searches names and exact IDs with a bounded summary projection', async () => {
    const response = await search(' 42 ')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ users: [user] })
    expect(findUsers).toHaveBeenCalledWith({
      where: { OR: [
        { name: { contains: '42', mode: 'insensitive' } },
        { nickname: { contains: '42', mode: 'insensitive' } },
        { qqId: '42' },
        { telegramId: '42' },
        { id: 42 },
      ] },
      select: { id: true, name: true, nickname: true, qqId: true, telegramId: true },
      orderBy: { id: 'asc' },
      take: 20,
    })
  })

  it('escapes search wildcards and rejects empty queries', async () => {
    expect((await search(' ')).status).toBe(400)
    expect(findUsers).not.toHaveBeenCalled()
    expect((await search('a%_')).status).toBe(200)
    expect(findUsers).toHaveBeenCalledWith(expect.objectContaining({
      where: { OR: expect.arrayContaining([{ name: { contains: 'a\\%\\_', mode: 'insensitive' } }]) },
    }))
  })

  it('denies both list and search to non-admin users', async () => {
    findUser.mockResolvedValue({ roles: [] })
    expect((await GET()).status).toBe(403)
    expect((await search('42')).status).toBe(403)
    expect(findUsers).not.toHaveBeenCalled()
  })
})
