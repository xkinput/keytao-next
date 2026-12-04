import { NextRequest } from 'next/server'
import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  findTask: vi.fn(),
  commitFiles: vi.fn(),
}))

vi.mock('@/lib/adminAuth', () => ({
  checkAdminPermission: vi.fn().mockResolvedValue({ authorized: true }),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    syncTask: { findUnique: mocks.findTask, update: vi.fn() },
  },
}))

vi.mock('@/lib/services/githubSync', () => ({
  createGithubSyncService: () => ({
    filterChangedFiles: (_branch: string, files: unknown) => files,
    commitFiles: mocks.commitFiles,
  }),
}))

import { POST } from './route'

it('commits using a noreply trailer for a contributor who opted out', async () => {
  const creator = {
    id: 42,
    name: 'Key Tao',
    nickname: 'Contributor',
    email: 'private@example.com',
    recordGithubContribution: false,
  }
  mocks.findTask.mockResolvedValue({
    status: 'Running',
    githubBranch: 'sync-test',
    processedFiles: [],
    pendingFiles: ['phrase.dict.yaml'],
    batches: [{ creator }],
  })

  const response = await POST(new NextRequest('http://localhost/api/admin/sync-to-github/commit-batch', {
    method: 'POST',
    body: JSON.stringify({
      taskId: 'task-1',
      files: [{ name: 'phrase.dict.yaml', content: 'dictionary' }],
      processedCount: 1,
      totalCount: 1,
    }),
  }))

  expect(response?.status).toBe(200)
  expect(mocks.commitFiles).toHaveBeenCalledOnce()
  const message = mocks.commitFiles.mock.calls[0][2]
  expect(message).toContain('Co-authored-by: Contributor <42+KeyTao@users.noreply.keytao.rea.ink>')
  expect(message).not.toContain(creator.email)
  expect(mocks.findTask.mock.calls[0][0].select.batches.select.creator.select)
    .toMatchObject({ id: true, recordGithubContribution: true })
})
