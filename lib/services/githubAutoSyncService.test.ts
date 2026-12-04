import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  findBatches: vi.fn(),
  commitFiles: vi.fn(),
  createPullRequest: vi.fn().mockResolvedValue({ number: 1, html_url: 'https://example.com/pull/1' }),
  mergePullRequest: vi.fn().mockResolvedValue({ merged: true, mergeCommitSha: 'sha' }),
}))

vi.mock('@/lib/prisma', () => {
  const batch = {
    count: vi.fn().mockResolvedValue(1),
    findMany: mocks.findBatches,
    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
  }
  const syncTask = {
    findMany: vi.fn().mockResolvedValue([]),
    findFirst: vi.fn().mockResolvedValue(null),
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
    generateBranchName: () => 'sync-test',
    getOrCreateBranch: vi.fn(),
    commitFiles: mocks.commitFiles,
    createPullRequest: mocks.createPullRequest,
    mergePullRequest: mocks.mergePullRequest,
    getNextReleaseTag: vi.fn().mockResolvedValue({ latestTag: 'v1.0.0', nextTag: 'v1.0.1' }),
    createReleaseForTag: vi.fn().mockResolvedValue({ tagName: 'v1.0.1' }),
    createAndPushTag: vi.fn(),
  }),
}))

import { runGithubAutoSync } from './githubAutoSyncService'

it('uses a noreply trailer in automatic sync commits and pull requests for an opted-out contributor', async () => {
  const creator = {
    id: 42,
    name: 'Key Tao',
    nickname: 'Contributor',
    email: 'private@example.com',
    recordGithubContribution: false,
  }
  mocks.findBatches.mockResolvedValue([{
    id: 'batch-1',
    contentVersion: 1,
    creator,
    pullRequests: [{ type: 'Single', action: 'Create' }],
  }])

  await expect(runGithubAutoSync({ threshold: 0 })).resolves.toMatchObject({ success: true, triggered: true })

  const trailer = 'Co-authored-by: Contributor <42+KeyTao@users.noreply.keytao.rea.ink>'
  for (const mock of [mocks.commitFiles, mocks.createPullRequest, mocks.mergePullRequest]) {
    expect(mock).toHaveBeenCalledOnce()
    const message = mock.mock.calls[0][2]
    expect(message).toContain(trailer)
    expect(message).not.toContain(creator.email)
  }
  expect(mocks.findBatches.mock.calls[0][0].include.creator.select)
    .toMatchObject({ id: true, recordGithubContribution: true })
})
