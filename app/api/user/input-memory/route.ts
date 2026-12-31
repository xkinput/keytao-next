import { prisma } from '@/lib/prisma'
import { getUserCloudLimits } from '@/lib/cloudLimits'
import { lockSchemePackages } from '@/lib/schemeSync'
import {
  formatInputMemoryMeta,
  inputMemoryError,
  inputMemorySession,
  noStoreJson,
} from '@/lib/inputMemoryHttp'

export async function GET() {
  try {
    const { session, response } = await inputMemorySession()
    if (response) return response

    const [{ limits }, row] = await Promise.all([
      getUserCloudLimits(session.id),
      prisma.userInputMemory.findUnique({
        where: { userId: session.id },
        select: { revision: true, count: true, bytes: true, updatedAt: true, clearedAt: true },
      }),
    ])

    return noStoreJson(formatInputMemoryMeta(row, limits.memoryEntries))
  } catch (error) {
    return inputMemoryError(error)
  }
}

export async function DELETE() {
  try {
    const { session, response } = await inputMemorySession()
    if (response) return response

    const payload = await prisma.$transaction(async tx => {
      await lockSchemePackages(tx, session.id)
      const now = new Date()
      const [existing, { limits }] = await Promise.all([
        tx.userInputMemory.findUnique({
          where: { userId: session.id },
          select: { revision: true, clearedAt: true },
        }),
        getUserCloudLimits(session.id, tx, now),
      ])
      const nextRevision = (existing?.revision ?? 0) + 1
      const clearedAt = existing?.clearedAt && existing.clearedAt.getTime() >= now.getTime()
        ? new Date(existing.clearedAt.getTime() + 1)
        : now
      const row = await tx.userInputMemory.upsert({
        where: { userId: session.id },
        create: {
          userId: session.id,
          revision: nextRevision,
          count: 0,
          bytes: 0,
          content: null,
          updatedAt: null,
          clearedAt,
        },
        update: {
          revision: nextRevision,
          count: 0,
          bytes: 0,
          content: null,
          updatedAt: null,
          clearedAt,
        },
        select: { revision: true, count: true, bytes: true, updatedAt: true, clearedAt: true },
      })
      return formatInputMemoryMeta(row, limits.memoryEntries)
    }, { timeout: 15_000 })

    return noStoreJson(payload)
  } catch (error) {
    return inputMemoryError(error)
  }
}
