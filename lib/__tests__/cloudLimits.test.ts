import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CLOUD_LIMITS,
  maxStoredSchemeVersions,
  publicCloudLimitsForTier,
  resolveCloudTier,
} from '@/lib/cloudLimits'

describe('cloudLimits', () => {
  const now = new Date('2026-12-31T08:00:00Z')
  const past = new Date('2026-12-01T08:00:00Z')
  const future = new Date('2027-01-31T08:00:00Z')

  it('matches the contract constant map exactly', () => {
    expect(CLOUD_LIMITS).toEqual({
      free: { themes: 3, keyboards: 3, schemes: 3, memoryEntries: 2_000 },
      lite: { themes: 10, keyboards: 10, schemes: 10, memoryEntries: 10_000 },
      pro: { themes: 30, keyboards: 30, schemes: 20, memoryEntries: 30_000 },
      max: { themes: 100, keyboards: 100, schemes: 50, memoryEntries: 100_000 },
    })
  })

  it('keeps memoryEntries out of client-safe cloudLimitsData.ts', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'lib/cloudLimitsData.ts'), 'utf8')
    expect(src).not.toContain('memoryEntries')
    expect(src).not.toMatch(/\b(2_?000|10_?000|30_?000|100_?000|3e4|1e5)\b/)
  })

  it('maps active paid tiers and treats trial (any tier), expired, revoked, canceled, future, and missing as free', () => {
    expect(resolveCloudTier(null, now)).toBe('free')
    expect(resolveCloudTier({ tier: 'trial', status: 'TRIAL', startsAt: past, expiresAt: future }, now)).toBe('free')
    expect(resolveCloudTier({ tier: 'pro', status: 'TRIAL', startsAt: past, expiresAt: future }, now)).toBe('free')
    expect(resolveCloudTier({ tier: 'max', status: 'TRIAL', startsAt: past, expiresAt: future }, now)).toBe('free')
    expect(resolveCloudTier({ tier: 'lite', status: 'ACTIVE', startsAt: past, expiresAt: future }, now)).toBe('lite')
    expect(resolveCloudTier({ tier: 'pro', status: 'ACTIVE', startsAt: past, expiresAt: future }, now)).toBe('pro')
    expect(resolveCloudTier({ tier: 'max', status: 'ACTIVE', startsAt: past, expiresAt: null }, now)).toBe('max')
    expect(resolveCloudTier({ tier: 'pro', status: 'ACTIVE', startsAt: past, expiresAt: past }, now)).toBe('free')
    expect(resolveCloudTier({ tier: 'pro', status: 'ACTIVE', startsAt: future, expiresAt: null }, now)).toBe('free')
    expect(resolveCloudTier({ tier: 'pro', status: 'EXPIRED', startsAt: past, expiresAt: future }, now)).toBe('free')
    expect(resolveCloudTier({ tier: 'pro', status: 'CANCELED', startsAt: past, expiresAt: future }, now)).toBe('free')
    expect(resolveCloudTier({ tier: 'pro', status: 'REVOKED', startsAt: past, expiresAt: future }, now)).toBe('free')
  })

  it('never includes memoryEntries in publicCloudLimitsForTier', () => {
    for (const tier of ['free', 'trial', 'lite', 'pro', 'max', 'unknown']) {
      const pub = publicCloudLimitsForTier(tier)
      expect(Object.keys(pub).sort()).toEqual(['keyboards', 'schemes', 'themes'])
      expect('memoryEntries' in pub).toBe(false)
    }
    expect(publicCloudLimitsForTier('lite')).toEqual({ themes: 10, keyboards: 10, schemes: 10 })
    expect(publicCloudLimitsForTier('pro')).toEqual({ themes: 30, keyboards: 30, schemes: 20 })
    expect(publicCloudLimitsForTier('max')).toEqual({ themes: 100, keyboards: 100, schemes: 50 })
    expect(publicCloudLimitsForTier('trial')).toEqual({ themes: 3, keyboards: 3, schemes: 3 })
  })

  it('scales stored scheme version cap with plan and existing downgraded schemes', () => {
    expect(maxStoredSchemeVersions(3, 0)).toBe(20)
    expect(maxStoredSchemeVersions(3, 3)).toBe(20)
    expect(maxStoredSchemeVersions(10, 1)).toBe(50)
    expect(maxStoredSchemeVersions(20, 1)).toBe(100)
    expect(maxStoredSchemeVersions(50, 1)).toBe(250)
    expect(maxStoredSchemeVersions(3, 15)).toBe(75)
  })
})
