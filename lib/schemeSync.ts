import type { Prisma } from '@prisma/client'
import { after, NextResponse } from 'next/server'
import { AuthInfrastructureError, getSession } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { checkRateLimit } from '@/lib/rateLimit'
import { deleteObject, isObjectStorageConfigured, PRESIGN_EXPIRY_SECONDS } from '@/lib/objectStorage'
import { InvalidJsonBodyError, RequestBodyTooLargeError } from '@/lib/limitedJsonBody'
import type { CloudPackageKind } from '@/lib/cloudLimits'

export const MAX_READY_PACKAGES = 20
export const MAX_PENDING_PACKAGES = 5
export const PACKAGE_UPLOAD_RETENTION_MS = (PRESIGN_EXPIRY_SECONDS + 60) * 1000
export const STORAGE_DELETION_SWEEP_LIMIT = 20
export const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const

export const schemePackageSelect = {
  id: true,
  schemeKey: true,
  name: true,
  version: true,
  size: true,
  sha256: true,
  createAt: true,
} as const

export function uploadWindowEnd(createAt: Date): Date {
  return new Date(createAt.getTime() + PACKAGE_UPLOAD_RETENTION_MS)
}

export async function enqueueStorageDeletions(
  tx: Prisma.TransactionClient,
  items: ReadonlyArray<{ storageKey: string; deleteAfter: Date }>,
): Promise<void> {
  if (items.length === 0) return
  await tx.storageDeletion.createMany({
    data: items.map(item => ({
      storageKey: item.storageKey,
      deleteAfter: item.deleteAfter,
    })),
    skipDuplicates: true,
  })
}

/**
 * Moves expired PENDING package rows of all users into `storage_deletions`, then deletes
 * up to 20 due storage objects. Storage is called outside any database transaction, so a slow
 * or hanging storage service never pins one of the few pool connections. Deleting an object
 * twice is harmless, and a key whose deletion fails stays queued for a later sweep.
 */
export async function sweepDueStorageDeletions(now = new Date()): Promise<void> {
  const cutoff = new Date(now.getTime() - PACKAGE_UPLOAD_RETENTION_MS)

  await prisma.$transaction(async tx => {
    const expired = await tx.$queryRaw<Array<{ id: number; storageKey: string; createAt: Date }>>`
      SELECT "id", "storageKey", "createAt"
      FROM "scheme_packages"
      WHERE "status" = 'PENDING' AND "createAt" < ${cutoff}
      ORDER BY "createAt" ASC
      LIMIT ${STORAGE_DELETION_SWEEP_LIMIT}
      FOR UPDATE SKIP LOCKED
    `
    if (expired.length === 0) return
    await enqueueStorageDeletions(
      tx,
      expired.map(row => ({
        storageKey: row.storageKey,
        deleteAfter: uploadWindowEnd(row.createAt),
      })),
    )
    await tx.schemePackage.deleteMany({
      where: { id: { in: expired.map(row => row.id) } },
    })
  }, { timeout: 10_000 })

  const due = await prisma.$queryRaw<Array<{ storageKey: string }>>`
    SELECT d."storageKey"
    FROM "storage_deletions" d
    WHERE d."deleteAfter" <= ${now}
      AND NOT EXISTS (SELECT 1 FROM "scheme_packages" p WHERE p."storageKey" = d."storageKey")
    ORDER BY d."deleteAfter" ASC
    LIMIT ${STORAGE_DELETION_SWEEP_LIMIT}
  `
  const results = await Promise.allSettled(due.map(row => deleteObject(row.storageKey)))
  const deleted = due.filter((_, index) => results[index].status === 'fulfilled').map(row => row.storageKey)
  if (deleted.length > 0) {
    await prisma.storageDeletion.deleteMany({ where: { storageKey: { in: deleted } } })
  }
}

let storageSweepRunning = false

/** Runs one sweep after the reply has been sent; at most one per process at a time. */
export function scheduleStorageSweep(): void {
  if (storageSweepRunning) return
  storageSweepRunning = true
  const run = () => sweepDueStorageDeletions()
    .catch(() => undefined)
    .finally(() => {
      storageSweepRunning = false
    })
  try {
    after(run)
  } catch {
    void run()
  }
}

export function cloudLimitErrorMessage(kind: CloudPackageKind, limit: number): string {
  const label = kind === 'theme' ? '主题' : kind === 'keyboard' ? '键盘' : '方案'
  return `当前套餐最多同步 ${limit} 个${label}`
}

export async function schemeSyncSession(packages = false) {
  const session = await getSession()
  if (!session) {
    return { response: NextResponse.json({ error: '未登录' }, { status: 401, headers: NO_STORE_HEADERS }) }
  }
  // One sync sends list, upload and confirmation right after each other, for every theme and keyboard.
  const { allowed, retryAfterMs } = checkRateLimit(`scheme-sync:${session.id}`, 10)
  if (!allowed) {
    return {
      response: NextResponse.json({ error: '请求过于频繁', retryAfterMs }, {
        status: 429,
        headers: { ...NO_STORE_HEADERS, 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) },
      }),
    }
  }
  if (packages && !isObjectStorageConfigured()) {
    return { response: NextResponse.json({ error: '对象存储未配置' }, { status: 503, headers: NO_STORE_HEADERS }) }
  }
  return { session }
}

export function schemeSyncError(error: unknown, status = 500) {
  if (error instanceof AuthInfrastructureError) {
    return NextResponse.json({ error: '认证服务暂不可用' }, { status: 503, headers: NO_STORE_HEADERS })
  }
  if (error instanceof InvalidJsonBodyError || error instanceof RequestBodyTooLargeError) {
    return NextResponse.json({ error: error.message }, { status: error.status, headers: NO_STORE_HEADERS })
  }
  return NextResponse.json({ error: '方案同步失败，请稍后重试' }, { status, headers: NO_STORE_HEADERS })
}

export function isJsonObject(value: unknown): value is Prisma.InputJsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function parseSchemePackageId(id: string) {
  const parsed = Number(id)
  return /^\d+$/.test(id) && Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 2147483647
    ? parsed : null
}

export async function lockSchemePackages(tx: Prisma.TransactionClient, userId: number) {
  // Share a user row lock across creation, completion and deletion to enforce quotas.
  await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${userId} FOR UPDATE`
}
