import { createHash, createHmac, randomBytes } from 'node:crypto'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as detail } from './route'
import { GET as preview } from './preview/route'
import { GET as list } from '../latest-draft/items/route'
import { GET as publicDetail } from '@/app/api/batches/[id]/route'
import { GET as publicPreview } from '@/app/api/batches/[id]/preview/route'
import { GET as publicPr } from '@/app/api/pull-requests/[id]/route'

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  batch: { findUnique: vi.fn(), findFirst: vi.fn() },
  pullRequest: { findUnique: vi.fn() },
  resolveUserByPlatform: vi.fn(),
  checkBatchConflictsWithWeight: vi.fn(),
}))
vi.mock('next/headers', () => ({ headers: mocks.headers }))
vi.mock('@/lib/prisma', () => ({ prisma: { batch: mocks.batch, pullRequest: mocks.pullRequest } }))
vi.mock('@/lib/auth', () => ({ getSession: async () => null }))
vi.mock('@/lib/adminAuth', () => ({ checkAdminPermission: vi.fn(), checkIsAdmin: vi.fn() }))
vi.mock('@/lib/services/batchConflictService', () => ({
  checkBatchConflictsWithWeight: mocks.checkBatchConflictsWithWeight,
}))
vi.mock('@/lib/services/batchCodeMove', () => ({
  findVerifiedMoveIds: async () => new Set(),
  hasManualReviewFlag: () => false,
}))
vi.mock('@/lib/botUserResolver', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/botUserResolver')>(),
  resolveUserByPlatform: mocks.resolveUserByPlatform,
}))

const token = 'test-bot-token'
const secret = 'test-delegation-secret'
const batchId = 'my-batch'
const creatorId = 7
const params = { params: Promise.resolve({ id: batchId }) }
const batch = { id: batchId, contentVersion: 4, creatorId, status: 'Draft', pullRequests: [] }

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('BOT_API_TOKEN', token)
  vi.stubEnv('BOT_IDENTITY_SECRET', secret)
  mocks.resolveUserByPlatform.mockResolvedValue({ id: creatorId })
  mocks.batch.findUnique.mockResolvedValue(batch)
})
afterEach(() => vi.unstubAllEnvs())

function request(path: string, platform = 'qq', botToken: string | null = token, signingKey?: string) {
  const url = new URL(path, 'https://keytao.test')
  url.searchParams.set('platform', platform)
  url.searchParams.set('platformId', '123')
  const headers = new Headers()
  if (botToken !== null) headers.set('X-Bot-Token', botToken)
  if (signingKey) {
    const ts = String(Math.floor(Date.now() / 1000))
    const nonce = randomBytes(16).toString('hex')
    const digest = createHash('sha256').update('').digest('hex')
    const canonical = ['GET', url.pathname, platform, '123', ts, nonce, digest].join('\n')
    headers.set('X-Bot-User-Ts', ts)
    headers.set('X-Bot-User-Nonce', nonce)
    headers.set('X-Bot-User-Sig', createHmac('sha256', signingKey).update(canonical).digest('hex'))
  }
  mocks.headers.mockResolvedValue(headers)
  return new NextRequest(url, { headers })
}

describe.each([
  ['/api/bot/batches/my-batch', detail],
  ['/api/bot/batches/my-batch/preview', preview],
] as const)('%s', (path, get) => {
  it.each(['qq', 'telegram', 'web'])('serves an owned draft to %s', async (platform) => {
    const response = await get(request(path, platform, token, platform === 'web' ? secret : undefined), params)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toMatchObject(get === detail
      ? { batch }
      : { contentVersion: 4, preview: { changes: [], rejected: [], summary: { added: 0 } } })
    expect(mocks.resolveUserByPlatform).toHaveBeenCalledWith(platform, '123')
  })

  it.each([undefined, 'forged-key'])('rejects invalid web delegation (%s)', async (signingKey) => {
    expect((await get(request(path, 'web', token, signingKey), params)).status).toBe(401)
    expect(mocks.batch.findUnique).not.toHaveBeenCalled()
  })

  it.each([null, 'wrong-token'])('rejects an invalid token (%s)', async (botToken) => {
    expect((await get(request(path, 'qq', botToken), params)).status).toBe(401)
    expect(mocks.batch.findUnique).not.toHaveBeenCalled()
  })

  it.each(['Draft', 'Rejected'])('hides another user’s %s batch', async (status) => {
    mocks.batch.findUnique.mockResolvedValue({ ...batch, status, creatorId: creatorId + 1 })
    expect((await get(request(path), params)).status).toBe(404)
  })
})

it('includes persisted snapshot fields alongside calculated weights', async () => {
  const rows = [
    { id: 1, userId: 7, weight: null, targetPhraseId: null, targetFingerprint: null },
    { id: 2, userId: 8, weight: 21, targetPhraseId: 123, targetFingerprint: 'target-hash' },
  ]
  mocks.batch.findFirst.mockResolvedValue({ ...batch, pullRequests: rows })
  mocks.checkBatchConflictsWithWeight.mockResolvedValue(rows.map(({ id }) => ({
    id: String(id), calculatedWeight: 30, conflict: { hasConflict: false },
  })))
  const response = await list(request('/api/bot/batches/latest-draft/items?batchId=my-batch'))
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    batchId, batchStatus: 'Draft', creatorId, contentVersion: 4,
    items: rows.map(row => ({ ...row, persistedWeight: row.weight, weight: 30 })),
  })
  expect(mocks.batch.findFirst).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ id: batchId, creatorId }),
  }))
})

it('keeps public draft routes private even when a caller supplies a bot token', async () => {
  mocks.pullRequest.findUnique.mockResolvedValue({ id: 42, batch })
  for (const [get, path, id] of [
    [publicDetail, '/api/batches/my-batch', batchId],
    [publicPreview, '/api/batches/my-batch/preview', batchId],
    [publicPr, '/api/pull-requests/42', '42'],
  ] as const) {
    const response = await get(request(path), { params: Promise.resolve({ id }) })
    expect(response.status).toBe(404)
  }
})
