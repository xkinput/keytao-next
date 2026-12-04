import { checkIsAdmin } from '@/lib/adminAuth'
import { prisma } from '@/lib/prisma'

export const LEVELS = [
  { value: 1, name: '新手', minApprovedCount: 0 },
  { value: 2, name: '入门', minApprovedCount: 1 },
  { value: 3, name: '熟手', minApprovedCount: 20 },
  { value: 4, name: '骨干', minApprovedCount: 100 },
  { value: 5, name: '专家', minApprovedCount: 500 },
  { value: 6, name: '大师', minApprovedCount: 2000 },
] as const

export function levelFor(approvedCount: number) {
  const { value, name } = LEVELS.findLast(level => approvedCount >= level.minApprovedCount) ?? LEVELS[0]
  return { value, name, approvedCount }
}

export type UserLevelAndBadges = {
  level: ReturnType<typeof levelFor>
  badges: { key: 'sponsor' | 'admin'; name: string }[]
}

export async function getUserLevelAndBadges(userId: number): Promise<UserLevelAndBadges> {
  const [approvedCount, sponsor, isAdmin] = await Promise.all([
    prisma.pullRequest.count({ where: { userId, status: 'Approved' } }),
    prisma.sponsor.findFirst({ where: { userId }, select: { id: true } }),
    checkIsAdmin(userId),
  ])

  const badges: UserLevelAndBadges['badges'] = []
  if (sponsor) badges.push({ key: 'sponsor', name: '赞助者' })
  if (isAdmin) badges.push({ key: 'admin', name: '管理员' })

  return { level: levelFor(approvedCount), badges }
}
