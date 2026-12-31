import { isActiveSubscription } from '@/lib/services/aiQuota'

export type CloudTier = 'free' | 'lite' | 'pro' | 'max'
export type CloudPackageKind = 'scheme' | 'theme' | 'keyboard'

export interface CloudLimits {
  themes: number
  keyboards: number
  schemes: number
  memoryEntries: number
}

export interface PublicCloudLimits {
  themes: number
  keyboards: number
  schemes: number
}

export const CLOUD_LIMITS: Readonly<Record<CloudTier, Readonly<CloudLimits>>> = {
  free: { themes: 3, keyboards: 3, schemes: 3, memoryEntries: 2_000 },
  lite: { themes: 10, keyboards: 10, schemes: 10, memoryEntries: 10_000 },
  pro: { themes: 30, keyboards: 30, schemes: 20, memoryEntries: 30_000 },
  max: { themes: 100, keyboards: 100, schemes: 50, memoryEntries: 100_000 },
}

export const PACKAGE_MAX_BYTES: Readonly<Record<CloudPackageKind, number>> = {
  scheme: 30 * 1024 * 1024,
  theme: 12 * 1024 * 1024,
  keyboard: 1 * 1024 * 1024,
}

export const SCHEME_VERSIONS_PER_SLOT = 5
export const MIN_SCHEME_VERSION_CAP = 20

/**
 * Total stored READY scheme versions allowed for a user.
 * Keeps the legacy floor of 20 versions while scaling with the plan limit
 * (or existing distinct scheme keys after a downgrade so existing schemes can still be updated).
 */
export function maxStoredSchemeVersions(planSchemeLimit: number, existingDistinctSchemes: number): number {
  return Math.max(MIN_SCHEME_VERSION_CAP, Math.max(planSchemeLimit, existingDistinctSchemes) * SCHEME_VERSIONS_PER_SLOT)
}

export function isCloudPackageKind(value: unknown): value is CloudPackageKind {
  return value === 'scheme' || value === 'theme' || value === 'keyboard'
}

export function packageLimitForKind(limits: CloudLimits, kind: CloudPackageKind): number {
  if (kind === 'theme') return limits.themes
  if (kind === 'keyboard') return limits.keyboards
  return limits.schemes
}

export function publicCloudLimitsForTier(tier: string): PublicCloudLimits {
  const normalized: CloudTier =
    tier === 'lite' || tier === 'pro' || tier === 'max' ? tier : 'free'
  const { themes, keyboards, schemes } = CLOUD_LIMITS[normalized]
  return { themes, keyboards, schemes }
}

export interface SubscriptionForCloudTier {
  tier: string
  status: string
  startsAt: Date
  expiresAt: Date | null
}

/**
 * Resolves the effective cloud tier using the same active-subscription rule as AI plans.
 * Trial, expired, canceled, revoked, and missing subscriptions all map to `free`.
 */
export function resolveCloudTier(
  subscription: SubscriptionForCloudTier | null,
  now = new Date(),
): CloudTier {
  if (!isActiveSubscription(subscription, now) || !subscription) {
    return 'free'
  }
  if (subscription.tier === 'lite' || subscription.tier === 'pro' || subscription.tier === 'max') {
    return subscription.tier
  }
  return 'free'
}
