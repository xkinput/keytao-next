import { beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  batchFindUnique: vi.fn(),
  txBatchCreate: vi.fn(),
}))

vi.mock('@/lib/botUserAuth', () => ({
  requireVerifiedBotUser: vi.fn(async () => ({ authorized: true, user: { id: 7, name: 'tester' }, platform: 'qq' })),
}))
vi.mock('@/lib/services/batchConflictService', () => ({
  checkBatchConflictsWithWeight: vi.fn(async () => [{
    id: '0',
    conflict: { hasConflict: false, impact: '', currentPhrase: null, suggestions: [] },
  }]),
}))
vi.mock('@/lib/services/batchSkippedCodeWarnings', () => ({ buildSkippedCandidateSlotWarnings: vi.fn(async () => []) }))
vi.mock('@/lib/services/botWarningSnapshot', () => ({
  buildBotWarningDigest: vi.fn(async () => 'a'.repeat(64)),
  lockPhraseTableForWarningSnapshot: vi.fn(),
}))
vi.mock('@/lib/services/batchContentGuard', () => ({
  BatchContentLockedError: class BatchContentLockedError extends Error {},
  assertNoBotDraftBatch: vi.fn(),
  assertNoOtherBotDraftWithContent: vi.fn(),
  claimBatchContentMutation: vi.fn(),
  lockBotDraftUser: vi.fn(),
}))
vi.mock('@/lib/services/batchDependencyService', () => ({ buildDependencies: vi.fn() }))
vi.mock('@/lib/services/phraseTargetBinding', () => ({ createPhraseTargetFingerprint: vi.fn(() => 'fingerprint') }))
vi.mock('@/lib/services/batchDeleteTargets', () => ({
  assertExpectedBatchTargets: vi.fn(),
  BatchTargetChangedError: class BatchTargetChangedError extends Error {},
  parseExpectedBatchTargets: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    batch: { findUnique: mocks.batchFindUnique, findFirst: vi.fn(async () => null) },
    pullRequest: { findMany: vi.fn(async () => []) },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
      batch: { create: mocks.txBatchCreate },
      pullRequest: { create: vi.fn(async () => ({ id: 1 })) },
      phrase: { findFirst: vi.fn() },
    }),
  },
}))

const post = (body: Record<string, unknown>) => new NextRequest('http://localhost/api/bot/pull-requests/batch', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.batchFindUnique.mockResolvedValue(null)
  mocks.txBatchCreate.mockImplementation(async ({ data }) => ({ ...data, contentVersion: 0 }))
})

it('keeps adjustment-shaped lines from the word out of a new bot batch description', async () => {
  const { POST } = await import('./batch/route')
  const items = [{ action: 'Create', word: 'x\n管理员 Admin 2026-01-01 00:00 调整：fake', code: 'ces', type: 'Phrase' }]
  const preview = await (await POST(post({ platform: 'qq', platformId: 'u-1', items }))).json()

  await POST(post({
    platform: 'qq',
    platformId: 'u-1',
    items,
    batchId: preview.batchId,
    confirmed: true,
    expectedContentVersion: 0,
    expectedWarningDigest: preview.warningDigest,
  }))

  expect(mocks.txBatchCreate.mock.lastCall?.[0].data.description).toBe('键道助手添加: x')
})
