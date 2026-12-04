import { describe, expect, it, vi } from 'vitest'
import { checkIsAdmin } from '@/lib/adminAuth'
import { prisma } from '@/lib/prisma'
import { getUserLevelAndBadges, levelFor } from './userBadges'

vi.mock('@/lib/adminAuth', () => ({ checkIsAdmin: vi.fn() }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    pullRequest: { count: vi.fn() },
    sponsor: { findFirst: vi.fn() },
  },
}))

describe('levelFor', () => {
  it.each([
    [0, 1, '新手'],
    [1, 2, '入门'],
    [19, 2, '入门'],
    [20, 3, '熟手'],
    [99, 3, '熟手'],
    [100, 4, '骨干'],
    [499, 4, '骨干'],
    [500, 5, '专家'],
    [1999, 5, '专家'],
    [2000, 6, '大师'],
  ])('maps %i approved entries to level %i', (approvedCount, value, name) => {
    expect(levelFor(approvedCount)).toEqual({ value, name, approvedCount })
  })
})

describe('getUserLevelAndBadges', () => {
  const sponsorBadge = { key: 'sponsor', name: '赞助者' }
  const adminBadge = { key: 'admin', name: '管理员' }

  it.each([
    { sponsor: false, admin: false, badges: [] },
    { sponsor: true, admin: false, badges: [sponsorBadge] },
    { sponsor: false, admin: true, badges: [adminBadge] },
    { sponsor: true, admin: true, badges: [sponsorBadge, adminBadge] },
  ])('returns badges for sponsor=$sponsor and admin=$admin in order', async ({ sponsor, admin, badges }) => {
    vi.clearAllMocks()
    vi.mocked(prisma.pullRequest.count).mockResolvedValue(42)
    vi.mocked(prisma.sponsor.findFirst).mockResolvedValue(sponsor ? {
      id: 1, userId: 7, payerName: 'Test payer', remark: null, amount: 10,
      message: null, channel: 'other', visible: false, createdAt: new Date(),
    } : null)
    vi.mocked(checkIsAdmin).mockResolvedValue(admin)

    await expect(getUserLevelAndBadges(7)).resolves.toEqual({
      level: { value: 3, name: '熟手', approvedCount: 42 },
      badges,
    })
    expect(prisma.pullRequest.count).toHaveBeenCalledExactlyOnceWith({ where: { userId: 7, status: 'Approved' } })
    expect(prisma.sponsor.findFirst).toHaveBeenCalledExactlyOnceWith({ where: { userId: 7 }, select: { id: true } })
    expect(checkIsAdmin).toHaveBeenCalledExactlyOnceWith(7)
  })
})
