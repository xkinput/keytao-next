import { prisma } from '@/lib/prisma'
import { deleteObject, isObjectStorageConfigured } from '@/lib/objectStorage'
import { lockSchemePackages } from '@/lib/schemeSync'

export interface DeleteAccountResult {
  deleted: boolean
  deletedStorageKeys: string[]
}

/**
 * Deletes a user account together with all database rows (via cascades) and all
 * associated private/market storage objects so no user files remain orphaned.
 */
export async function deleteUserAccount(userId: number): Promise<DeleteAccountResult> {
  return prisma.$transaction(async tx => {
    await lockSchemePackages(tx, userId)
    const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true } })
    if (!user) {
      return { deleted: false, deletedStorageKeys: [] }
    }

    const [packages, marketFiles] = await Promise.all([
      tx.schemePackage.findMany({
        where: { userId },
        select: { storageKey: true },
      }),
      tx.marketFile.findMany({
        where: {
          OR: [
            { userId },
            { item: { userId } },
          ],
        },
        select: { id: true, storageKey: true },
      }),
    ])

    const storageKeys = Array.from(new Set([
      ...packages.map(pkg => pkg.storageKey),
      ...marketFiles.map(file => file.storageKey),
    ]))

    if (storageKeys.length > 0) {
      if (!isObjectStorageConfigured()) {
        throw new Error('Object storage is not configured; cannot delete user storage objects')
      }
      const results = await Promise.allSettled(storageKeys.map(key => deleteObject(key)))
      const failed = results.find(result => result.status === 'rejected')
      if (failed?.status === 'rejected') {
        throw failed.reason
      }
    }

    if (marketFiles.length > 0) {
      await tx.marketFile.deleteMany({
        where: { id: { in: marketFiles.map(file => file.id) } },
      })
    }

    await tx.user.delete({ where: { id: userId } })
    return { deleted: true, deletedStorageKeys: storageKeys }
  }, { timeout: 30_000 })
}
