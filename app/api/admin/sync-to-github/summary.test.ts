import type { Prisma } from '@prisma/client'
import { NextRequest } from 'next/server'
import { assert, expect, it, vi } from 'vitest'

const selectBatches = vi.fn((select: Prisma.UserSelect) => [{
  id: 'batch-1',
  contentVersion: 1,
  creator: {
    id: 1,
    name: 'Rea',
    nickname: null,
    email: 'rea@example.com',
    ...(select.recordGithubContribution ? { recordGithubContribution: true } : {}),
  },
  pullRequests: [{ type: 'Single', action: 'Create' }],
}])

type BatchQuery = { include: { creator: { select: Prisma.UserSelect } } }

vi.mock('@/lib/adminAuth', () => ({
  checkAdminPermission: vi.fn().mockResolvedValue({ authorized: true }),
}))

vi.mock('@/lib/prisma', () => {
  const batch = {
    findMany: ({ include }: BatchQuery) => selectBatches(include.creator.select),
    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
  }
  const syncTask = {
    findUnique: ({ include }: { include: { batches: BatchQuery } }) => ({
      id: 'task-1',
      status: 'Failed',
      batches: selectBatches(include.batches.include.creator.select),
    }),
    create: vi.fn().mockResolvedValue({ id: 'task-1' }),
    update: vi.fn(),
  }
  return {
    prisma: {
      batch,
      syncTask,
      phrase: { findMany: vi.fn().mockResolvedValue([{ word: '字', code: 'zi', type: 'Single' }]) },
      $transaction: (run: (tx: { batch: typeof batch; syncTask: typeof syncTask }) => unknown) =>
        run({ batch, syncTask }),
    },
  }
})

vi.mock('@/lib/services/githubSync', () => ({
  createGithubSyncService: () => ({
    getBaseBranchName: () => 'main',
    filterChangedFiles: (_branch: string, files: unknown) => files,
  }),
}))

import { POST as prepare } from './prepare/route'
import { POST as retry } from './retry/[taskId]/route'

it.each([
  ['prepare', prepare],
  ['retry', () => retry(
    new NextRequest('http://localhost/api/admin/sync-to-github/retry/task-1', { method: 'POST' }),
    { params: Promise.resolve({ taskId: 'task-1' }) },
  )],
] as const)('%s keeps the account email in the PR trailer for an opted-in contributor', async (_route, post) => {
  selectBatches.mockClear()

  const response = await post()

  assert.isDefined(response)
  expect(response.status).toBe(200)
  expect((await response.json()).summary).toContain('Co-authored-by: Rea <rea@example.com>')
  expect(selectBatches).toHaveBeenCalledWith(expect.objectContaining({ recordGithubContribution: true }))
})
