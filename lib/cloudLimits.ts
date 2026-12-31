import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import {
  CLOUD_LIMITS,
  resolveCloudTier,
  type CloudLimits,
  type CloudTier,
} from '@/lib/cloudLimitsData'

export {
  CLOUD_LIMITS,
  MIN_SCHEME_VERSION_CAP,
  PACKAGE_MAX_BYTES,
  SCHEME_VERSIONS_PER_SLOT,
  isCloudPackageKind,
  maxStoredSchemeVersions,
  packageLimitForKind,
  publicCloudLimitsForTier,
  resolveCloudTier,
  type CloudLimits,
  type CloudPackageKind,
  type CloudTier,
  type PublicCloudLimits,
  type SubscriptionForCloudTier,
} from '@/lib/cloudLimitsData'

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
