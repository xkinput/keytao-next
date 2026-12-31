import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { deleteUserAccount } from '@/lib/services/accountDeletion'
import { getUserAiEntitlement } from '@/lib/services/aiEntitlement'
import { resetRateLimit } from '@/lib/sharedRateLimit'

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  configured: vi.fn(),
  presignPut: vi.fn(),
  presignGet: vi.fn(),
  headObject: vi.fn(),
  deleteObject: vi.fn(),
  checkRateLimit: vi.fn(),
}))

vi.mock('@/lib/auth', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/auth')>(),
  getSession: mocks.getSession,
}))

vi.mock('@/lib/rateLimit', () => ({
  checkRateLimit: mocks.checkRateLimit,
}))

vi.mock('@/lib/objectStorage', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/objectStorage')>(),
  isObjectStorageConfigured: mocks.configured,
  presignPut: mocks.presignPut,
  presignGet: mocks.presignGet,
  headObject: mocks.headObject,
  deleteObject: mocks.deleteObject,
}))

const SHA256 = 'a'.repeat(64)
const ORIGINAL_MEMORY_KEY = process.env.INPUT_MEMORY_KEY
const TEST_KEY = randomBytes(32).toString('base64')
const OTHER_KEY = randomBytes(32).toString('base64')

const createdUserIds: number[] = []
const createdCodeHashes: string[] = []
const uploadedObjects = new Map<string, { size: number; sha256: string }>()

async function createUser(label: string) {
  const suffix = randomUUID().slice(0, 8)
  const user = await prisma.user.create({
    data: {
      name: `cm_${label}_${suffix}`,
      email: `test_cm_${label}_${suffix}@example.com`,
    },
  })
  createdUserIds.push(user.id)
  return user
}

function setSessionUser(user: { id: number; name: string | null } | null) {
  mocks.getSession.mockResolvedValue(user ? { id: user.id, name: user.name ?? 'user' } : null)
}

function makeMemoryGzip(entryCount: number, prefix = 'w'): Buffer {
  const lines: string[] = ['M\t1']
  for (let i = 0; i < entryCount; i++) {
    lines.push(`U\t${prefix}${String(i).padStart(6, '0')}\tval\t1\t1700000000`)
  }
  return gzipSync(Buffer.from(lines.join('\n') + '\n', 'utf8'))
}

function memoryPutRequest(body: Buffer, baseRevision: string | number | null) {
  const headers = new Headers({ 'Content-Type': 'application/gzip' })
  if (baseRevision !== null) {
    headers.set('X-Memory-Base', String(baseRevision))
  }
  return new NextRequest('http://localhost/api/user/input-memory/content', {
    method: 'PUT',
    headers,
    body: new Uint8Array(body),
  })
}

function packageRequest(method: string, body?: unknown, suffix = '') {
  return new NextRequest(`http://localhost/api/user/scheme-packages${suffix}`, {
    method,
    ...(body === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  })
}

function idContext(id: number) {
  return { params: Promise.resolve({ id: String(id) }) }
}

async function uploadPackage(
  payload: { kind?: 'scheme' | 'theme' | 'keyboard'; schemeKey: string; name: string; version?: string; size?: number },
  completeBody?: Record<string, unknown>,
) {
  const { POST: createPkg } = await import('../scheme-packages/route')
  const { POST: completePkg } = await import('../scheme-packages/[id]/complete/route')

  const size = payload.size ?? 1024
  const createRes = await createPkg(packageRequest('POST', {
    ...payload,
    size,
    sha256: SHA256,
  }))
  if (createRes.status !== 201) {
    return { createRes, completeRes: null as Response | null, id: null as number | null }
  }
  const created = await createRes.json() as { id: number }
  const row = await prisma.schemePackage.findUniqueOrThrow({ where: { id: created.id } })
  uploadedObjects.set(row.storageKey, { size, sha256: SHA256 })

  const completeRes = await completePkg(
    packageRequest('POST', completeBody, `/${created.id}/complete`),
    idContext(created.id),
  )
  return { createRes, completeRes, id: created.id, storageKey: row.storageKey }
}

beforeEach(() => {
  vi.clearAllMocks()
  uploadedObjects.clear()
  process.env.INPUT_MEMORY_KEY = TEST_KEY
  mocks.configured.mockReturnValue(true)
  mocks.checkRateLimit.mockReturnValue({ allowed: true, retryAfterMs: 0 })
  mocks.presignPut.mockImplementation((key: string, meta: { contentLength: number }) => ({
    url: `https://files.example.test/u/${encodeURIComponent(key)}`,
    headers: { 'Content-Length': String(meta.contentLength), 'Content-Type': 'application/zip' },
  }))
  mocks.presignGet.mockImplementation((key: string) => `https://files.example.test/d/${encodeURIComponent(key)}`)
  mocks.headObject.mockImplementation(async (key: string) => uploadedObjects.get(key) ?? null)
  mocks.deleteObject.mockImplementation(async (key: string) => {
    uploadedObjects.delete(key)
  })
})

afterEach(async () => {
  for (const id of createdUserIds) {
    await resetRateLimit(`input-memory:${id}`).catch(() => undefined)
    await resetRateLimit(`cloud-usage:${id}`).catch(() => undefined)
  }
})

afterAll(async () => {
  if (ORIGINAL_MEMORY_KEY === undefined) {
    delete process.env.INPUT_MEMORY_KEY
  } else {
    process.env.INPUT_MEMORY_KEY = ORIGINAL_MEMORY_KEY
  }
  if (createdCodeHashes.length > 0) {
    await prisma.redemptionCode.deleteMany({ where: { codeHash: { in: createdCodeHashes } } })
  }
  if (createdUserIds.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } })
  }
})

describe('input memory routes (PostgreSQL)', () => {
  it('enforces auth, missing/wrong key, full lifecycle, bomb, tabs/newlines, and Cache-Control: no-store', async () => {
    const metaRoute = await import('../input-memory/route')
    const contentRoute = await import('../input-memory/content/route')
    const user = await createUser('mem')

    // 401 when signed out
    setSessionUser(null)
    const unauth = await metaRoute.GET()
    expect(unauth.status).toBe(401)
    expect(unauth.headers.get('cache-control')).toBe('no-store')

    // Empty initial state
    setSessionUser(user)
    const emptyMeta = await metaRoute.GET()
    expect(emptyMeta.status).toBe(200)
    expect(emptyMeta.headers.get('cache-control')).toBe('no-store')
    expect(await emptyMeta.json()).toEqual({
      revision: 0,
      count: 0,
      bytes: 0,
      updatedAt: null,
      clearedAt: null,
      limit: 2_000,
      allowed: 2_000,
    })

    const missingContent = await contentRoute.GET()
    expect(missingContent.status).toBe(404)
    expect(missingContent.headers.get('cache-control')).toBe('no-store')

    // 503 without key
    delete process.env.INPUT_MEMORY_KEY
    const putNoKey = await contentRoute.PUT(memoryPutRequest(makeMemoryGzip(1), 0))
    expect(putNoKey.status).toBe(503)
    const getNoKey = await contentRoute.GET()
    expect(getNoKey.status).toBe(503)
    process.env.INPUT_MEMORY_KEY = TEST_KEY

    // 400 for bomb, tabs/newlines, bad base
    const zeroBomb = gzipSync(Buffer.alloc(20 * 1024 * 1024))
    expect((await contentRoute.PUT(memoryPutRequest(zeroBomb, 0))).status).toBe(400)
    expect((await contentRoute.PUT(memoryPutRequest(gzipSync(Buffer.from('M\t1\nU\ta\tb\tc\t1\t1\n')), 0))).status).toBe(400)
    expect((await contentRoute.PUT(memoryPutRequest(gzipSync(Buffer.from('M\t1\nU\ta\nb\t1\t1\n')), 0))).status).toBe(400)
    expect((await contentRoute.PUT(memoryPutRequest(makeMemoryGzip(1), null))).status).toBe(400)

    // 413 when over free limit (2,001 > 2,000)
    const overLimit = await contentRoute.PUT(memoryPutRequest(makeMemoryGzip(2_001), 0))
    expect(overLimit.status).toBe(413)
    expect(await overLimit.json()).toMatchObject({ limit: 2_000, allowed: 2_000, count: 2_001 })

    // 200 valid PUT
    const doc = makeMemoryGzip(5)
    const putOk = await contentRoute.PUT(memoryPutRequest(doc, 0))
    expect(putOk.status).toBe(200)
    expect(putOk.headers.get('cache-control')).toBe('no-store')
    const putJson = await putOk.json()
    expect(putJson).toMatchObject({
      revision: 1,
      count: 5,
      bytes: doc.byteLength,
      clearedAt: null,
      limit: 2_000,
      allowed: 2_000,
    })
    expect(typeof putJson.updatedAt).toBe('string')

    // Stored DB bytes are encrypted
    const dbRow = await prisma.userInputMemory.findUniqueOrThrow({ where: { userId: user.id } })
    expect(dbRow.content).not.toBeNull()
    expect(Buffer.from(dbRow.content!).equals(doc)).toBe(false)

    // 200 GET content returns exact gzip + X-Memory-Revision
    const getOk = await contentRoute.GET()
    expect(getOk.status).toBe(200)
    expect(getOk.headers.get('x-memory-revision')).toBe('1')
    expect(getOk.headers.get('cache-control')).toBe('no-store')
    expect(Buffer.from(await getOk.arrayBuffer()).equals(doc)).toBe(true)

    // Wrong key -> 503
    process.env.INPUT_MEMORY_KEY = OTHER_KEY
    const getWrongKey = await contentRoute.GET()
    expect(getWrongKey.status).toBe(503)
    process.env.INPUT_MEMORY_KEY = TEST_KEY

    // 409 stale base
    const stalePut = await contentRoute.PUT(memoryPutRequest(makeMemoryGzip(6), 0))
    expect(stalePut.status).toBe(409)
    expect(await stalePut.json()).toMatchObject({ revision: 1 })

    // DELETE removes content, increments revision, sets clearedAt in unix ms
    const delRes = await metaRoute.DELETE()
    expect(delRes.status).toBe(200)
    expect(delRes.headers.get('cache-control')).toBe('no-store')
    const delJson = await delRes.json()
    expect(delJson).toMatchObject({
      revision: 2,
      count: 0,
      bytes: 0,
      updatedAt: null,
      limit: 2_000,
      allowed: 2_000,
    })
    expect(typeof delJson.clearedAt).toBe('number')
    expect(delJson.clearedAt).toBeGreaterThan(1_700_000_000_000)

    expect((await contentRoute.GET()).status).toBe(404)
  })

  it('serializes two concurrent PUTs with the same base revision via row lock', async () => {
    const contentRoute = await import('../input-memory/content/route')
    const user = await createUser('race_put')
    setSessionUser(user)

    const [r1, r2] = await Promise.all([
      contentRoute.PUT(memoryPutRequest(makeMemoryGzip(3, 'a'), 0)),
      contentRoute.PUT(memoryPutRequest(makeMemoryGzip(4, 'b'), 0)),
    ])
    const statuses = [r1.status, r2.status].sort((a, b) => a - b)
    expect(statuses).toEqual([200, 409])

    const conflict = r1.status === 409 ? r1 : r2
    expect(await conflict.json()).toMatchObject({ revision: 1 })
  })

  it('serializes concurrent PUT against DELETE cleanly via row lock', async () => {
    const metaRoute = await import('../input-memory/route')
    const contentRoute = await import('../input-memory/content/route')
    const user = await createUser('race_del')
    setSessionUser(user)

    const seed = await contentRoute.PUT(memoryPutRequest(makeMemoryGzip(2), 0))
    expect(seed.status).toBe(200)

    const [putRes, delRes] = await Promise.all([
      contentRoute.PUT(memoryPutRequest(makeMemoryGzip(5, 'n'), 1)),
      metaRoute.DELETE(),
    ])
    expect(delRes.status).toBe(200)
    expect([200, 409]).toContain(putRes.status)

    const after = await prisma.userInputMemory.findUniqueOrThrow({ where: { userId: user.id } })
    expect(after.content).toBeNull()
    expect(after.count).toBe(0)
    expect(after.clearedAt).not.toBeNull()
    expect(after.revision).toBe(putRes.status === 200 ? 3 : 2)
  })

  it('preserves 10,000 entries after downgrade to free (limit 2,000), allows updates up to 10,000, blocks enlarging', async () => {
    const metaRoute = await import('../input-memory/route')
    const contentRoute = await import('../input-memory/content/route')
    const user = await createUser('downgrade_mem')
    setSessionUser(user)

    const now = new Date()
    await prisma.userSubscription.create({
      data: {
        userId: user.id,
        tier: 'lite',
        status: 'ACTIVE',
        source: 'ADMIN_GRANT',
        startsAt: new Date(now.getTime() - 86_400_000),
        expiresAt: new Date(now.getTime() + 86_400_000),
      },
    })

    const tenK = await contentRoute.PUT(memoryPutRequest(makeMemoryGzip(10_000), 0))
    expect(tenK.status).toBe(200)
    expect(await tenK.json()).toMatchObject({ revision: 1, count: 10_000, limit: 10_000, allowed: 10_000 })

    // Downgrade by expiring subscription -> free limit 2,000
    await prisma.userSubscription.update({
      where: { userId: user.id },
      data: { expiresAt: new Date(now.getTime() - 1000) },
    })

    const metaAfter = await (await metaRoute.GET()).json()
    expect(metaAfter).toMatchObject({ revision: 1, count: 10_000, limit: 2_000, allowed: 10_000 })

    // Cannot enlarge to 10,001
    const enlarge = await contentRoute.PUT(memoryPutRequest(makeMemoryGzip(10_001), 1))
    expect(enlarge.status).toBe(413)
    expect(await enlarge.json()).toMatchObject({ limit: 2_000, allowed: 10_000, count: 10_001 })

    // Can update at 10,000
    const updateSame = await contentRoute.PUT(memoryPutRequest(makeMemoryGzip(10_000, 'u'), 1))
    expect(updateSame.status).toBe(200)
    expect(await updateSame.json()).toMatchObject({ revision: 2, count: 10_000, limit: 2_000, allowed: 10_000 })

    // Shrinking to 9,500 lowers allowed to 9,500
    const shrink = await contentRoute.PUT(memoryPutRequest(makeMemoryGzip(9_500, 's'), 2))
    expect(shrink.status).toBe(200)
    expect(await shrink.json()).toMatchObject({ revision: 3, count: 9_500, limit: 2_000, allowed: 9_500 })

    const enlargeAfterShrink = await contentRoute.PUT(memoryPutRequest(makeMemoryGzip(9_501, 'e'), 3))
    expect(enlargeAfterShrink.status).toBe(413)
    expect(await enlargeAfterShrink.json()).toMatchObject({ limit: 2_000, allowed: 9_500, count: 9_501 })
  })
})

describe('scheme packages kind, replaces, cloud limits, old App compat, and usage (PostgreSQL)', () => {
  it('enforces distinct-key limits with old versions, downgrade updates, replaces CAS, foreign ids, and old App compat', async () => {
    const packagesRoute = await import('../scheme-packages/route')
    const completeRoute = await import('../scheme-packages/[id]/complete/route')
    const itemRoute = await import('../scheme-packages/[id]/route')
    const usageRoute = await import('../cloud-usage/route')

    const userA = await createUser('pkg_a')
    const userB = await createUser('pkg_b')
    setSessionUser(userA)

    // Trial counts as free (3/3/3)
    const now = new Date()
    await prisma.userSubscription.create({
      data: {
        userId: userA.id,
        tier: 'trial',
        status: 'TRIAL',
        source: 'TRIAL',
        startsAt: new Date(now.getTime() - 10_000),
        expiresAt: new Date(now.getTime() + 86_400_000),
      },
    })

    // Old App sends NO kind: uploads 2 versions of s1, 1 of s2, 1 of s3 (3 distinct schemes, 4 rows)
    expect((await uploadPackage({ schemeKey: 's1', name: 'Scheme 1 v1', version: '1.0' })).completeRes?.status).toBe(200)
    expect((await uploadPackage({ schemeKey: 's1', name: 'Scheme 1 v2', version: '1.1' })).completeRes?.status).toBe(200)
    expect((await uploadPackage({ schemeKey: 's2', name: 'Scheme 2' })).completeRes?.status).toBe(200)
    expect((await uploadPackage({ schemeKey: 's3', name: 'Scheme 3' })).completeRes?.status).toBe(200)

    // Another version of existing scheme s1 is allowed
    expect((await uploadPackage({ schemeKey: 's1', name: 'Scheme 1 v3', version: '1.2' })).completeRes?.status).toBe(200)

    // 4th distinct scheme is rejected with 403 cloud_limit
    const fourthScheme = await uploadPackage({ schemeKey: 's4', name: 'Scheme 4' })
    expect(fourthScheme.createRes.status).toBe(403)
    expect(await fourthScheme.createRes.json()).toMatchObject({
      code: 'cloud_limit',
      kind: 'scheme',
      used: 3,
      limit: 3,
    })

    // Size limits for theme (12 MB) and keyboard (1 MB)
    expect((await uploadPackage({ kind: 'theme', schemeKey: 't_big', name: 'Big', size: 12 * 1024 * 1024 + 1 })).createRes.status).toBe(400)
    expect((await uploadPackage({ kind: 'keyboard', schemeKey: 'k_big', name: 'Big', size: 1 * 1024 * 1024 + 1 })).createRes.status).toBe(400)

    // Theme replaces CAS & atomic replacement
    const t1v1 = await uploadPackage({ kind: 'theme', schemeKey: 'theme_1', name: 'Theme 1' }, { replaces: null })
    expect(t1v1.completeRes?.status).toBe(200)
    const t1v1Id = t1v1.id!
    const t1v1Key = t1v1.storageKey!

    // Wrong replaces -> 409 { currentId }
    const t1Conflict = await uploadPackage({ kind: 'theme', schemeKey: 'theme_1', name: 'Theme 1 bad' }, { replaces: null })
    expect(t1Conflict.completeRes?.status).toBe(409)
    expect(await t1Conflict.completeRes?.json()).toMatchObject({ currentId: t1v1Id })

    // Correct replaces -> 200, old DB row removed, old object deleted
    const t1v2 = await uploadPackage({ kind: 'theme', schemeKey: 'theme_1', name: 'Theme 1 v2' }, { replaces: t1v1Id })
    expect(t1v2.completeRes?.status).toBe(200)
    expect(await prisma.schemePackage.findUnique({ where: { id: t1v1Id } })).toBeNull()
    expect(mocks.deleteObject).toHaveBeenCalledWith(t1v1Key)

    // Keyboard creation
    const k1 = await uploadPackage({ kind: 'keyboard', schemeKey: 'kb_1', name: 'KB 1' }, { replaces: null })
    expect(k1.completeRes?.status).toBe(200)

    // Old App GET without ?kind= sees ONLY scheme packages and exact legacy keys
    const legacyList = await (await packagesRoute.GET(packageRequest('GET'))).json() as { packages: Record<string, unknown>[] }
    expect(legacyList.packages).toHaveLength(5)
    for (const pkg of legacyList.packages) {
      expect(Object.keys(pkg).sort()).toEqual(['createAt', 'id', 'name', 'schemeKey', 'sha256', 'size', 'version'])
      expect(['s1', 's2', 's3']).toContain(pkg.schemeKey)
    }

    // Filtered GET ?kind=theme sees only the replaced theme
    const themeList = await (await packagesRoute.GET(packageRequest('GET', undefined, '?kind=theme'))).json() as { packages: { id: number }[] }
    expect(themeList.packages.map(p => p.id)).toEqual([t1v2.id])

    // cloud-usage reports distinct keys and trial -> tier 'free'
    const usageRes = await usageRoute.GET()
    expect(usageRes.status).toBe(200)
    expect(usageRes.headers.get('cache-control')).toBe('no-store')
    expect(await usageRes.json()).toEqual({
      tier: 'free',
      themes: { used: 1, limit: 3 },
      keyboards: { used: 1, limit: 3 },
      schemes: { used: 3, limit: 3 },
    })

    // Downgrade scenario: grant Lite, add s4 & s5 (5 distinct schemes), expire back to Free -> can update s5, cannot add s6
    await prisma.userSubscription.update({
      where: { userId: userA.id },
      data: { tier: 'lite', status: 'ACTIVE', expiresAt: new Date(now.getTime() + 86_400_000) },
    })
    expect((await uploadPackage({ schemeKey: 's4', name: 'Scheme 4' })).completeRes?.status).toBe(200)
    expect((await uploadPackage({ schemeKey: 's5', name: 'Scheme 5' })).completeRes?.status).toBe(200)

    await prisma.userSubscription.update({
      where: { userId: userA.id },
      data: { expiresAt: new Date(now.getTime() - 1000) },
    })
    // Existing s5 can still be updated
    expect((await uploadPackage({ schemeKey: 's5', name: 'Scheme 5 v2' })).completeRes?.status).toBe(200)
    // New s6 is refused
    const s6 = await uploadPackage({ schemeKey: 's6', name: 'Scheme 6' })
    expect(s6.createRes.status).toBe(403)
    expect(await s6.createRes.json()).toMatchObject({ code: 'cloud_limit', kind: 'scheme', used: 5, limit: 3 })

    // Foreign ID isolation: User B cannot GET, DELETE, complete, or replace User A's packages
    setSessionUser(userB)
    expect((await itemRoute.GET(packageRequest('GET', undefined, `/${t1v2.id!}`), idContext(t1v2.id!))).status).toBe(404)
    expect((await itemRoute.DELETE(packageRequest('DELETE', undefined, `/${t1v2.id!}`), idContext(t1v2.id!))).status).toBe(404)
    expect((await completeRoute.POST(packageRequest('POST', { replaces: null }, `/${t1v2.id!}/complete`), idContext(t1v2.id!))).status).toBe(404)

    const foreignReplace = await uploadPackage(
      { kind: 'theme', schemeKey: 'theme_1', name: 'User B theme' },
      { replaces: t1v2.id! },
    )
    expect(foreignReplace.completeRes?.status).toBe(409)
    expect(await foreignReplace.completeRes?.json()).toMatchObject({ currentId: null })
    // User A's theme is untouched
    expect(await prisma.schemePackage.findUnique({ where: { id: t1v2.id! } })).not.toBeNull()

    // Plans in entitlement include cloudLimits without memoryEntries
    const entitlement = await getUserAiEntitlement(userA.id)
    expect(entitlement.plans.length).toBeGreaterThanOrEqual(3)
    for (const plan of entitlement.plans) {
      expect(plan.cloudLimits).toBeDefined()
      expect(Object.keys(plan.cloudLimits).sort()).toEqual(['keyboards', 'schemes', 'themes'])
    }
    const litePlan = entitlement.plans.find(p => p.tier === 'lite')
    const proPlan = entitlement.plans.find(p => p.tier === 'pro')
    const maxPlan = entitlement.plans.find(p => p.tier === 'max')
    expect(litePlan?.cloudLimits).toEqual({ themes: 10, keyboards: 10, schemes: 10 })
    expect(proPlan?.cloudLimits).toEqual({ themes: 30, keyboards: 30, schemes: 20 })
    expect(maxPlan?.cloudLimits).toEqual({ themes: 100, keyboards: 100, schemes: 50 })
  })
})

describe('account deletion cascades and storage cleanup (PostgreSQL)', () => {
  it('deletes all database records and storage objects when deleting a user account', async () => {
    const user = await createUser('del_acct')
    const now = new Date()
    const codeHash = createHash('sha256').update(`CM-DEL-${randomUUID()}`).digest('hex')
    createdCodeHashes.push(codeHash)

    const pkgKey1 = `scheme-packages/${user.id}/${randomUUID()}.zip`
    const pkgKey2 = `scheme-packages/${user.id}/${randomUUID()}.zip`
    const marketKey = `market/themes/${randomUUID()}.json`
    uploadedObjects.set(pkgKey1, { size: 100, sha256: SHA256 })
    uploadedObjects.set(pkgKey2, { size: 200, sha256: SHA256 })
    uploadedObjects.set(marketKey, { size: 50, sha256: SHA256 })

    await prisma.userInputMemory.create({
      data: { userId: user.id, revision: 1, count: 2, bytes: 32, content: Uint8Array.from([1, 2, 3]), updatedAt: now },
    })
    await prisma.schemeProfile.create({
      data: { userId: user.id, data: { active: 'keytao' } },
    })
    await prisma.schemePackage.createMany({
      data: [
        { userId: user.id, kind: 'scheme', schemeKey: 's1', name: 'S1', size: 100, sha256: SHA256, storageKey: pkgKey1, status: 'READY' },
        { userId: user.id, kind: 'theme', schemeKey: 't1', name: 'T1', size: 200, sha256: SHA256, storageKey: pkgKey2, status: 'READY' },
      ],
    })
    await prisma.userDictionaryEntry.create({
      data: { userId: user.id, word: '测试词', code: 'csc', type: 'Phrase' },
    })
    await prisma.userSubscription.create({
      data: { userId: user.id, tier: 'lite', status: 'ACTIVE', source: 'ADMIN_GRANT', startsAt: now },
    })
    await prisma.paymentOrder.create({
      data: { orderNo: `ORD-${randomUUID().slice(0, 12)}`, userId: user.id, channel: 'TRIAL', amountFen: 0, status: 'PAID' },
    })
    await prisma.aiUsageDaily.create({
      data: { userId: user.id, dateKey: '2026-12-31', predictCount: 3 },
    })
    await prisma.redemptionCode.create({
      data: { codeHash, codePreview: 'CM-DEL', durationDays: 30, usedByUserId: user.id, usedAt: now },
    })
    const marketItem = await prisma.marketItem.create({
      data: {
        id: `mk_${randomUUID().slice(0, 12)}`,
        userId: user.id,
        kind: 'theme',
        name: 'My Market Theme',
        formatVersion: 1,
        content: '{}',
        contentHash: SHA256,
        contentBytes: 2,
      },
    })
    await prisma.marketFile.create({
      data: {
        id: `mf_${randomUUID().slice(0, 12)}`,
        userId: user.id,
        itemId: marketItem.id,
        size: 50,
        sha256: SHA256,
        storageKey: marketKey,
        inPublic: true,
      },
    })

    const result = await deleteUserAccount(user.id)
    expect(result.deleted).toBe(true)
    expect(result.deletedStorageKeys.sort()).toEqual([marketKey, pkgKey1, pkgKey2].sort())
    expect(mocks.deleteObject).toHaveBeenCalledWith(pkgKey1)
    expect(mocks.deleteObject).toHaveBeenCalledWith(pkgKey2)
    expect(mocks.deleteObject).toHaveBeenCalledWith(marketKey)

    expect(await prisma.user.findUnique({ where: { id: user.id } })).toBeNull()
    expect(await prisma.userInputMemory.findUnique({ where: { userId: user.id } })).toBeNull()
    expect(await prisma.schemeProfile.findUnique({ where: { userId: user.id } })).toBeNull()
    expect(await prisma.schemePackage.count({ where: { userId: user.id } })).toBe(0)
    expect(await prisma.userDictionaryEntry.count({ where: { userId: user.id } })).toBe(0)
    expect(await prisma.userSubscription.findUnique({ where: { userId: user.id } })).toBeNull()
    expect(await prisma.paymentOrder.count({ where: { userId: user.id } })).toBe(0)
    expect(await prisma.aiUsageDaily.count({ where: { userId: user.id } })).toBe(0)
    expect(await prisma.marketItem.count({ where: { userId: user.id } })).toBe(0)
    expect(await prisma.marketFile.findUnique({ where: { storageKey: marketKey } })).toBeNull()

    // Redemption code remains spent (usedAt intact) with user link cleared
    const code = await prisma.redemptionCode.findUniqueOrThrow({ where: { codeHash } })
    expect(code.usedByUserId).toBeNull()
    expect(code.usedAt).not.toBeNull()
  })
})
