import { randomBytes, randomUUID } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { PACKAGE_UPLOAD_RETENTION_MS, sweepDueStorageDeletions } from '@/lib/schemeSync'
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
  if (createdUserIds.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } })
  }
  await prisma.storageDeletion.deleteMany({
    where: {
      OR: createdUserIds.map(id => ({ storageKey: { startsWith: `scheme-packages/${id}/` } })),
    },
  }).catch(() => undefined)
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

    // Wrong key -> GET returns 503, PUT refuses to overwrite (503) and leaves KEY_1 data intact,
    // while GET meta stays 200
    process.env.INPUT_MEMORY_KEY = OTHER_KEY
    const metaUnderWrongKey = await metaRoute.GET()
    expect(metaUnderWrongKey.status).toBe(200)
    expect(await metaUnderWrongKey.json()).toMatchObject({ revision: 1, count: 5 })
    const getWrongKey = await contentRoute.GET()
    expect(getWrongKey.status).toBe(503)
    const putWrongKey = await contentRoute.PUT(memoryPutRequest(makeMemoryGzip(2, 'bad'), 1))
    expect(putWrongKey.status).toBe(503)
    process.env.INPUT_MEMORY_KEY = TEST_KEY

    // Restoring KEY_1 still decrypts the original revision 1 content untouched
    const getAfterRollback = await contentRoute.GET()
    expect(getAfterRollback.status).toBe(200)
    expect(getAfterRollback.headers.get('x-memory-revision')).toBe('1')
    expect(Buffer.from(await getAfterRollback.arrayBuffer()).equals(doc)).toBe(true)

    // >256 T lines rejected with 400
    const tooManyTLines = ['M\t1']
    for (let i = 0; i < 257; i++) {
      tooManyTLines.push(`T\td${String(i).padStart(4, '0')}\t${i}`)
    }
    expect(
      (await contentRoute.PUT(memoryPutRequest(gzipSync(Buffer.from(tooManyTLines.join('\n') + '\n')), 1))).status,
    ).toBe(400)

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

    // Two DELETEs in the same millisecond still advance clearedAt to max(now, prev + 1 ms)
    const pinnedClearedAt = new Date(Date.now() + 60_000)
    await prisma.userInputMemory.update({
      where: { userId: user.id },
      data: { clearedAt: pinnedClearedAt },
    })
    const delAgain = await metaRoute.DELETE()
    expect(delAgain.status).toBe(200)
    const delAgainJson = await delAgain.json()
    expect(delAgainJson.clearedAt).toBe(pinnedClearedAt.getTime() + 1)

    expect((await contentRoute.GET()).status).toBe(404)
  })

  it('caps concurrent PUTs at 1 per user and 4 per process with 429 + Retry-After', async () => {
    const contentRoute = await import('../input-memory/content/route')
    const user = await createUser('race_put')
    setSessionUser(user)

    // Hold the first request open inside body streaming so a second PUT for the same user collides.
    const controllers: ReadableStreamDefaultController<Uint8Array>[] = []
    const slowBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controllers.push(controller)
      },
    })
    const firstReq = new NextRequest('http://localhost/api/user/input-memory/content', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/gzip', 'X-Memory-Base': '0' },
      body: slowBody,
      duplex: 'half',
    })
    const firstPromise = contentRoute.PUT(firstReq)
    await new Promise(resolve => setTimeout(resolve, 40))

    const secondRes = await contentRoute.PUT(memoryPutRequest(makeMemoryGzip(4, 'b'), 0))
    expect(secondRes.status).toBe(429)
    expect(Number(secondRes.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)

    controllers[0].enqueue(new Uint8Array(makeMemoryGzip(3, 'a')))
    controllers[0].close()
    const firstRes = await firstPromise
    expect(firstRes.status).toBe(200)

    // Process-wide cap of 4 concurrent PUTs across distinct users
    const users = await Promise.all([1, 2, 3, 4, 5].map(i => createUser(`proc_cap_${i}`)))
    const heldControllers: ReadableStreamDefaultController<Uint8Array>[] = []
    const inFlight: Promise<Response>[] = []
    for (let i = 0; i < 4; i++) {
      setSessionUser(users[i])
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          heldControllers.push(c)
        },
      })
      inFlight.push(contentRoute.PUT(new NextRequest('http://localhost/api/user/input-memory/content', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/gzip', 'X-Memory-Base': '0' },
        body: stream,
        duplex: 'half',
      })))
      await new Promise(resolve => setTimeout(resolve, 25))
    }

    // 5th distinct user hits global cap -> 429 with Retry-After
    setSessionUser(users[4])
    const fifthRes = await contentRoute.PUT(memoryPutRequest(makeMemoryGzip(1, 'e'), 0))
    expect(fifthRes.status).toBe(429)
    expect(Number(fifthRes.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)

    for (let i = 0; i < 4; i++) {
      heldControllers[i].enqueue(new Uint8Array(makeMemoryGzip(1, `u${i}`)))
      heldControllers[i].close()
    }
    const settled = await Promise.all(inFlight)
    expect(settled.map(r => r.status)).toEqual([200, 200, 200, 200])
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

    // Trial counts as free (3/3/3), even if the subscription row has a paid tier
    const now = new Date()
    await prisma.userSubscription.create({
      data: {
        userId: userA.id,
        tier: 'pro',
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

    // Wrong replaces -> 409 { currentId }, PENDING row removed immediately and key queued in storage_deletions
    const t1Conflict = await uploadPackage({ kind: 'theme', schemeKey: 'theme_1', name: 'Theme 1 bad' }, { replaces: null })
    expect(t1Conflict.completeRes?.status).toBe(409)
    expect(await t1Conflict.completeRes?.json()).toMatchObject({ currentId: t1v1Id })
    expect(await prisma.schemePackage.findUnique({ where: { id: t1Conflict.id! } })).toBeNull()
    expect(await prisma.storageDeletion.findUnique({ where: { storageKey: t1Conflict.storageKey! } })).not.toBeNull()

    // Correct replaces -> 200, old DB row removed, old key queued for end of upload window (not deleted prematurely)
    const t1v2 = await uploadPackage({ kind: 'theme', schemeKey: 'theme_1', name: 'Theme 1 v2' }, { replaces: t1v1Id })
    expect(t1v2.completeRes?.status).toBe(200)
    expect(await prisma.schemePackage.findUnique({ where: { id: t1v1Id } })).toBeNull()
    expect(mocks.deleteObject).not.toHaveBeenCalledWith(t1v1Key)
    const queuedReplace = await prisma.storageDeletion.findUnique({ where: { storageKey: t1v1Key } })
    expect(queuedReplace).not.toBeNull()
    expect(queuedReplace!.deleteAfter.getTime()).toBeGreaterThan(Date.now())

    // Sweeping after upload window deletes due keys and keeps failed deletions in storage_deletions
    mocks.deleteObject.mockRejectedValueOnce(new Error('transient R2 502'))
    await sweepDueStorageDeletions(new Date(Date.now() + PACKAGE_UPLOAD_RETENTION_MS + 60_000))
    const remainingAfterFailure = await prisma.storageDeletion.findMany({
      where: { storageKey: { in: [t1v1Key, t1Conflict.storageKey!] } },
    })
    expect(remainingAfterFailure.length).toBe(1)

    await sweepDueStorageDeletions(new Date(Date.now() + PACKAGE_UPLOAD_RETENTION_MS + 60_000))
    const remainingAfterRetry = await prisma.storageDeletion.findMany({
      where: { storageKey: { in: [t1v1Key, t1Conflict.storageKey!] } },
    })
    expect(remainingAfterRetry).toEqual([])
    expect(uploadedObjects.has(t1v1Key)).toBe(false)
    expect(uploadedObjects.has(t1Conflict.storageKey!)).toBe(false)

    // A queued key that a living package still points to is never deleted
    const livingKey = t1v2.storageKey!
    await prisma.storageDeletion.create({ data: { storageKey: livingKey, deleteAfter: new Date(0) } })
    await sweepDueStorageDeletions()
    expect(uploadedObjects.has(livingKey)).toBe(true)
    await prisma.storageDeletion.delete({ where: { storageKey: livingKey } })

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

  it('sweeps expired PENDING rows and due storage_deletions across users without locking out rejected uploads', async () => {
    const pkgsRoute = await import('../scheme-packages/route')
    const completeRoute = await import('../scheme-packages/[id]/complete/route')
    const itemRoute = await import('../scheme-packages/[id]/route')

    const userA = await createUser('sweep_a')
    const userB = await createUser('sweep_b')

    // User A leaves an expired PENDING row directly in DB (never uploads again)
    const oldCreatedAt = new Date(Date.now() - PACKAGE_UPLOAD_RETENTION_MS - 60_000)
    const expiredKey = `scheme-packages/${userA.id}/expired-abandoned.zip`
    uploadedObjects.set(expiredKey, { size: 128, sha256: SHA256 })
    const abandoned = await prisma.schemePackage.create({
      data: {
        userId: userA.id,
        kind: 'theme',
        schemeKey: 'abandoned',
        name: 'Abandoned',
        size: 128,
        sha256: SHA256,
        storageKey: expiredKey,
        status: 'PENDING',
        createAt: oldCreatedAt,
      },
    })

    // User B hits 6 consecutive 409 conflicts on complete -> never locked out of POST!
    setSessionUser(userB)
    const first = await uploadPackage({ kind: 'theme', schemeKey: 'b_t1', name: 'B T1' }, { replaces: null })
    expect(first.completeRes?.status).toBe(200)
    for (let i = 0; i < 6; i++) {
      const conflict = await uploadPackage({ kind: 'theme', schemeKey: 'b_t1', name: `Conflict ${i}` }, { replaces: null })
      expect(conflict.createRes.status).toBe(201)
      expect(conflict.completeRes?.status).toBe(409)
    }
    // User B can still POST a new package immediately
    const afterConflicts = await pkgsRoute.POST(packageRequest('POST', {
      kind: 'theme',
      schemeKey: 'b_t2',
      name: 'B T2',
      size: 256,
      sha256: SHA256,
    }))
    expect(afterConflicts.status).toBe(201)
    const afterJson = await afterConflicts.json() as { id: number }

    // User A's abandoned expired PENDING row was swept by User B's activity and its R2 object deleted!
    expect(await prisma.schemePackage.findUnique({ where: { id: abandoned.id } })).toBeNull()
    expect(uploadedObjects.has(expiredKey)).toBe(false)
    expect(await prisma.storageDeletion.findUnique({ where: { storageKey: expiredKey } })).toBeNull()

    // User B can DELETE a freshly created package immediately; storage key is queued for end of upload window
    const delRes = await itemRoute.DELETE(packageRequest('DELETE', undefined, `/${afterJson.id}`), idContext(afterJson.id))
    expect(delRes.status).toBe(200)
    expect(await prisma.schemePackage.findUnique({ where: { id: afterJson.id } })).toBeNull()

    // Clean up pending complete route unused import check
    expect(typeof completeRoute.POST).toBe('function')
  })
})
