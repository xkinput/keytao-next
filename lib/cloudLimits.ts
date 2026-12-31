import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import {
  PUBLIC_CLOUD_LIMITS,
  resolveCloudTier,
  type CloudTier,
  type PublicCloudLimits,
} from '@/lib/cloudLimitsData'

export {
  MIN_SCHEME_VERSION_CAP,
  PACKAGE_MAX_BYTES,
  PUBLIC_CLOUD_LIMITS,
  SCHEME_VERSIONS_PER_SLOT,
  isCloudPackageKind,
  maxStoredSchemeVersions,
  packageLimitForKind,
  publicCloudLimitsForTier,
  resolveCloudTier,
  type CloudPackageKind,
  type CloudTier,
  type PublicCloudLimits,
  type SubscriptionForCloudTier,
} from '@/lib/cloudLimitsData'

export interface CloudLimits extends PublicCloudLimits {
  memoryEntries: number
}

// Server-only constant map: memory entry limits must never be imported into client bundles.
export const CLOUD_LIMITS: Readonly<Record<CloudTier, Readonly<CloudLimits>>> = {
  free: { ...PUBLIC_CLOUD_LIMITS.free, memoryEntries: 2_000 },
  lite: { ...PUBLIC_CLOUD_LIMITS.lite, memoryEntries: 10_000 },
  pro: { ...PUBLIC_CLOUD_LIMITS.pro, memoryEntries: 30_000 },
  max: { ...PUBLIC_CLOUD_LIMITS.max, memoryEntries: 100_000 },
}

type SubscriptionReader = Pick<Prisma.TransactionClient, 'userSubscription'>

export async function getUserCloudLimits(
  userId: number,
  db: SubscriptionReader = prisma,
  now = new Date(),
): Promise<{ tier: CloudTier; limits: Readonly<CloudLimits> }> {
  const subscription = await db.userSubscription.findUnique({
    where: { userId },
    select: { tier: true, status: true, startsAt: true, expiresAt: true },
  })
  const tier = resolveCloudTier(subscription, now)
  return { tier, limits: CLOUD_LIMITS[tier] }
}
