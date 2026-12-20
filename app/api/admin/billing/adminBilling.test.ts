import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PUT } from '../users/[id]/subscription/route'
import { GET as overview } from './overview/route'
import { POST as confirm } from './orders/[orderNo]/confirm/route'
import { POST as cancel } from './orders/[orderNo]/cancel/route'
import { GET as listCodes, POST as createCodes } from './codes/route'
import { DELETE as revokeCode } from './codes/[id]/route'

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), findMany: vi.fn() },
  $transaction: vi.fn(),
  $queryRaw: vi.fn(),
  subscriptionPlan: { createMany: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn() },
  userSubscription: { findUnique: vi.fn(), upsert: vi.fn(), count: vi.fn(), groupBy: vi.fn() },
  aiUsageDaily: { aggregate: vi.fn(), groupBy: vi.fn(), updateMany: vi.fn() },
  paymentOrder: { create: vi.fn(), findUnique: vi.fn(), count: vi.fn(), updateMany: vi.fn(), findMany: vi.fn(), aggregate: vi.fn() },
  redemptionCode: { createMany: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
}))
const { getSession } = vi.hoisted(() => ({ getSession: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: db }))
vi.mock('@/lib/auth', () => ({ getSession }))

const params = Promise.resolve({ id: '42' })
const orderParams = Promise.resolve({ orderNo: 'KT42' })
const now = new Date('2026-09-30T16:30:00Z')
const plan = { id: 3, slug: 'lite_monthly', tier: 'lite', name: 'Lite', enabled: true, durationDays: 30 }
const existing = {
  planId: plan.id, tier: 'lite', status: 'ACTIVE', source: 'MANUAL_QR', startsAt: new Date('2026-09-01'),
  expiresAt: new Date('2026-10-05'), trialClaimedAt: new Date('2026-08-01'),
  bonusPredictBalance: 10, bonusTransformBalance: 1, bonusPredictUsed: 5, bonusTransformUsed: 3,
}

function json(body: unknown, method = 'POST') {
  return new Request('http://localhost/admin', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
}

function write(method = 'POST') {
  return new Request('http://localhost/admin', { method })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(now)
  getSession.mockResolvedValue({ id: 5 })
  db.user.findUnique.mockImplementation(async ({ where }) => ({
    id: where.id,
    roles: where.id === 5 ? [{ value: 'R:ROOT' }] : where.id === 6 ? [{ value: 'R:MANAGER' }] : [],
  }))
  db.$transaction.mockImplementation(fn => fn(db))
  db.subscriptionPlan.createMany.mockResolvedValue({ count: 0 })
  db.subscriptionPlan.findUnique.mockResolvedValue(plan)
  db.subscriptionPlan.findUniqueOrThrow.mockResolvedValue(plan)
  db.userSubscription.findUnique.mockResolvedValue(existing)
  db.userSubscription.upsert.mockImplementation(async ({ update }) => ({ ...existing, ...update, plan: update.planId ? plan : null }))
  db.aiUsageDaily.updateMany.mockResolvedValue({ count: 0 })
  db.paymentOrder.create.mockResolvedValue({ id: 1 })
})

afterEach(() => vi.useRealTimers())

describe('admin subscription', () => {
  it('extends from a future expiry and updates balances under the account lock', async () => {
    const response = await PUT(json({ extendDays: 7, addBonusPredict: 2, bonusTransformBalance: 4 }, 'PUT'), { params })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ subscription: {
      expiresAt: '2026-10-12T00:00:00.000Z', bonusPredictBalance: 12, bonusTransformBalance: 4,
      bonusPredictUsed: 5, bonusTransformUsed: 0,
    } })
    expect(db.$queryRaw).toHaveBeenCalledWith(expect.any(Array), 42)
    expect(db.userSubscription.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: expect.objectContaining({ trialClaimedAt: existing.trialClaimedAt, source: existing.source }),
    }))
  })

  it('sets a plan with an exact expiry and preserves prior trial history when revoking', async () => {
    const expiresAt = '2026-11-01T00:00:00+08:00'
    expect((await PUT(json({ planSlug: 'lite_monthly', expiresAt }, 'PUT'), { params })).status).toBe(200)
    expect(db.userSubscription.upsert).toHaveBeenLastCalledWith(expect.objectContaining({
      update: expect.objectContaining({ planId: plan.id, status: 'ACTIVE', expiresAt: new Date(expiresAt), source: 'ADMIN_GRANT' }),
    }))
    expect((await PUT(json({ revoke: true }, 'PUT'), { params })).status).toBe(200)
    expect(db.userSubscription.upsert).toHaveBeenLastCalledWith(expect.objectContaining({
      update: expect.objectContaining({
        planId: null, status: 'REVOKED', tier: 'free',
        bonusPredictBalance: 0, bonusTransformBalance: 0, bonusPredictUsed: 0, bonusTransformUsed: 0,
        trialClaimedAt: existing.trialClaimedAt,
      }),
    }))
    expect(db.paymentOrder.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        userId: 42,
        purpose: 'ADMIN_GRANT',
        channel: 'ADMIN_GRANT',
        amountFen: 0,
        status: 'CANCELED',
      }),
    }))
  })

  it('re-grants a 3-day trial with a persistent audit record, resets today trial counters, and preserves trialClaimedAt', async () => {
    const trialPlan = { id: 1, slug: 'trial', tier: 'trial', name: 'Trial', enabled: true, durationDays: 3 }
    db.subscriptionPlan.findUnique.mockResolvedValueOnce(trialPlan)
    db.userSubscription.upsert.mockImplementationOnce(async ({ update }) => ({ ...existing, ...update, plan: trialPlan }))
    const response = await PUT(json({ planSlug: 'trial', durationDays: 3, note: 're-test 3d' }, 'PUT'), { params })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      subscription: {
        tier: 'trial',
        status: 'TRIAL',
        hasUsedTrial: true,
        trialClaimedAt: existing.trialClaimedAt.toISOString(),
      },
    })
    expect(db.userSubscription.upsert).toHaveBeenLastCalledWith(expect.objectContaining({
      update: expect.objectContaining({
        tier: 'trial',
        status: 'TRIAL',
        source: 'ADMIN_GRANT',
        trialClaimedAt: existing.trialClaimedAt,
      }),
    }))
    expect(db.aiUsageDaily.updateMany).toHaveBeenCalledWith({
      where: { userId: 42, dateKey: '2026-10-01' },
      data: { trialPredictCount: 0, trialTransformCount: 0 },
    })
    expect(db.paymentOrder.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        userId: 42,
        purpose: 'ADMIN_GRANT',
        channel: 'ADMIN_GRANT',
        amountFen: 0,
        status: 'PAID',
        planId: trialPlan.id,
        payerNote: expect.stringContaining('re-test 3d'),
      }),
    }))
  })

  it('rejects conflicting expiry inputs and blocks unauthorized or non-root writes', async () => {
    expect((await PUT(json({ durationDays: 7, expiresAt: '2026-11-01T00:00:00Z' }, 'PUT'), { params })).status).toBe(400)
    getSession.mockResolvedValueOnce({ id: 6 })
    expect((await PUT(json({ revoke: true }, 'PUT'), { params })).status).toBe(403)
    getSession.mockResolvedValueOnce(null)
    expect((await PUT(json({ revoke: true }, 'PUT'), { params })).status).toBe(401)
    expect(db.$transaction).not.toHaveBeenCalled()
  })
})

describe('admin billing overview', () => {
  it('counts active plans and trials for managers and aggregates usage and revenue at the Shanghai month boundary', async () => {
    getSession.mockResolvedValueOnce({ id: 6 })
    db.userSubscription.groupBy.mockResolvedValue([{ tier: 'pro', _count: 2 }])
    db.userSubscription.count.mockResolvedValue(3)
    db.aiUsageDaily.aggregate.mockResolvedValueOnce({ _sum: { predictCount: 2, transformCount: 1, predictPromptTokens: 5, transformCompletionTokens: 8 } })
      .mockResolvedValueOnce({ _sum: { predictCount: 20, transformCount: 10, predictPromptTokens: 50 } })
    db.aiUsageDaily.groupBy.mockResolvedValue([{ userId: 42, _sum: { predictCount: 20, transformCount: 10 } }])
    db.paymentOrder.aggregate.mockResolvedValueOnce({ _sum: { amountFen: 7000 } }).mockResolvedValueOnce({ _sum: { amountFen: 1000 } })
    db.paymentOrder.findMany.mockResolvedValue([])
    db.user.findMany.mockResolvedValue([{ id: 42, name: 'keytao' }])
    const response = await overview()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      activeSubscribers: 2, activeTrials: 3, today: { predict: 2, transform: 1, tokens: 13 },
      last30Days: { predict: 20, transform: 10, tokens: 50 }, paidRevenueFen: 7000, monthRevenueFen: 1000,
      topUsers: [{ userId: 42, user: { name: 'keytao' } }],
    })
    expect(db.userSubscription.count.mock.calls[0][0].where).toMatchObject({
      startsAt: { lte: now }, status: 'TRIAL', OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    })
    expect(db.aiUsageDaily.aggregate.mock.calls[0][0].where).toEqual({ dateKey: '2026-10-01' })
    expect(db.aiUsageDaily.aggregate.mock.calls[1][0].where.dateKey).toEqual({ gte: '2026-09-02', lte: '2026-10-01' })
    expect(db.paymentOrder.aggregate.mock.calls[1][0].where.paidAt.gte).toEqual(new Date('2026-09-30T16:00:00Z'))
  })
})

describe('manual order confirmation', () => {
  it('activates exactly once and returns success when retried', async () => {
    db.paymentOrder.findUnique.mockResolvedValue({ id: 7, userId: 42, planId: plan.id, amountFen: 600, channel: 'MANUAL_QR', plan })
    db.paymentOrder.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 })
    db.paymentOrder.count.mockResolvedValueOnce(1)
    expect((await confirm(write(), { params: orderParams })).status).toBe(200)
    expect((await confirm(write(), { params: orderParams })).status).toBe(200)
    expect(db.$transaction).toHaveBeenCalledTimes(2)
    expect(db.paymentOrder.updateMany).toHaveBeenCalledWith({
      where: { id: 7, status: 'PENDING' }, data: { status: 'PAID', providerTradeNo: 'MANUAL_QR:KT42', paidAt: now },
    })
    expect(db.userSubscription.upsert).toHaveBeenCalledTimes(1)
  })

  it('rejects provider-managed orders and maintains a conditional cancellation', async () => {
    db.paymentOrder.findUnique.mockResolvedValue({ channel: 'APPLE_IAP' })
    expect((await confirm(write(), { params: orderParams })).status).toBe(404)
    db.paymentOrder.updateMany.mockResolvedValueOnce({ count: 0 })
    expect((await cancel(write(), { params: orderParams })).status).toBe(409)
    expect(db.paymentOrder.updateMany).toHaveBeenCalledWith({
      where: { orderNo: 'KT42', channel: 'MANUAL_QR', status: 'PENDING' }, data: { status: 'CANCELED' },
    })
    expect(db.userSubscription.upsert).not.toHaveBeenCalled()
  })
})

describe('admin redemption codes', () => {
  it('returns unique plaintext codes once and persists only hashes and previews', async () => {
    const response = await createCodes(json({ count: 2, planSlug: 'lite_monthly', durationDays: 14, bonusPredict: 25, note: ' pilot ' }))
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toContain('no-store')
    const { codes } = await response.json() as { codes: string[] }
    expect(new Set(codes).size).toBe(2)
    const { data } = db.redemptionCode.createMany.mock.calls[0][0]
    codes.forEach((code, index) => {
      expect(code).toMatch(/^[A-F0-9]{32}$/)
      expect(data[index]).toMatchObject({
        codeHash: createHash('sha256').update(code).digest('hex'),
        codePreview: `${code.slice(0, 4)}…${code.slice(-4)}`,
        planId: plan.id, durationDays: 14, bonusPredict: 25, note: 'pilot', createdByUserId: 5,
      })
      expect(JSON.stringify(data[index])).not.toContain(code)
    })
    db.redemptionCode.findMany.mockResolvedValue([{ id: 1, codePreview: data[0].codePreview, expiresAt: null }])
    expect(await (await listCodes()).json()).toEqual({ codes: [{ id: 1, codePreview: data[0].codePreview, expiresAt: null, isExpired: false }] })
    expect(db.redemptionCode.findMany.mock.calls[0][0].select).not.toHaveProperty('codeHash')
  })

  it('bounds batches, blocks non-root managers, and only revokes an unused code once', async () => {
    getSession.mockResolvedValueOnce({ id: 6 })
    expect((await createCodes(json({ count: 1, bonusPredict: 1 }))).status).toBe(403)
    expect((await createCodes(json({ count: 51, bonusPredict: 1 }))).status).toBe(400)
    expect(db.redemptionCode.createMany).not.toHaveBeenCalled()
    db.redemptionCode.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 })
    expect((await revokeCode(write('DELETE'), { params })).status).toBe(200)
    expect((await revokeCode(write('DELETE'), { params })).status).toBe(409)
    expect(db.redemptionCode.updateMany).toHaveBeenCalledWith({
      where: { id: 42, usedAt: null, revokedAt: null }, data: { revokedAt: now },
    })
  })
})
