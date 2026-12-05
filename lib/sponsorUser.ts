import { Prisma } from '@prisma/client'

export function parseSponsorUserId(value: unknown) {
  if (value === null || value === '') return null
  if (typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2_147_483_647) {
    return value
  }
}

export function handleMissingSponsorRelation(error: unknown) {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') return null
  throw error
}
