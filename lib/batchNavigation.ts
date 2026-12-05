import { prisma } from '@/lib/prisma'
import type { Prisma } from '@prisma/client'

export function batchOrder(ascending: boolean): Prisma.BatchOrderByWithRelationInput[] {
  const direction = ascending ? 'asc' : 'desc'
  return [{ createAt: direction }, { id: direction }]
}

export async function getBatchNeighbors(id: string, createAt: Date, where: Prisma.BatchWhereInput, ascending: boolean) {
  const relative = (before: boolean): Prisma.BatchWhereInput => {
    const comparison = before === ascending ? 'lt' : 'gt'
    return { AND: [where, { OR: [
      { createAt: { [comparison]: createAt } },
      { createAt, id: { [comparison]: id } },
    ] }] }
  }
  const [previous, next, before, total] = await Promise.all([
    prisma.batch.findFirst({ where: relative(true), select: { id: true }, orderBy: batchOrder(!ascending) }),
    prisma.batch.findFirst({ where: relative(false), select: { id: true }, orderBy: batchOrder(ascending) }),
    prisma.batch.count({ where: relative(true) }),
    prisma.batch.count({ where }),
  ])
  return { prevId: previous?.id ?? null, nextId: next?.id ?? null, position: before + 1, total }
}
