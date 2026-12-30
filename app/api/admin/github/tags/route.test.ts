import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const checkAdminPermissionMock = vi.fn()
const createGithubSyncServiceMock = vi.fn()

vi.mock('@/lib/adminAuth', () => ({
  checkAdminPermission: (...args: unknown[]) => checkAdminPermissionMock(...args),
}))

vi.mock('@/lib/services/githubSync', () => ({
  createGithubSyncService: (...args: unknown[]) => createGithubSyncServiceMock(...args),
}))

import { POST } from './route'

function makeRequest(body: Record<string, unknown>) {
  return new NextRequest('http://localhost:3000/api/admin/github/tags', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('POST /api/admin/github/tags', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('BOT_API_URL', 'http://bot.test///')
    vi.stubEnv('BOT_API_KEY', 'secret-bot-key')
    checkAdminPermissionMock.mockResolvedValue({
      authorized: true,
      user: { id: 1, name: 'rea', nickname: 'Rea' },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('pushes tag and triggers bot group announcement with commit summary', async () => {
    const service = {
      getLatestVersionTag: vi.fn().mockResolvedValue('v1.4.10'),
      getLatestCommitSha: vi.fn().mockResolvedValue('abc1234'),
      createAndPushTag: vi.fn().mockResolvedValue(undefined),
      getReleaseUrl: vi.fn().mockReturnValue('https://github.com/xkinput/KeyTao/releases/tag/v1.4.11'),
      getReleaseSummarySinceTag: vi.fn().mockResolvedValue({
        commits: ['feat: 新增词条优化'],
        contributors: ['Rea'],
      }),
    }
    createGithubSyncServiceMock.mockReturnValue(service)
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ success: true, sent: ['10001'], failed: [], chunks: 1 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    )

    const res = await POST(makeRequest({ tagName: 'v1.4.11', message: '版本更新说明' }))
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(json).toEqual({
      success: true,
      tagName: 'v1.4.11',
      releaseUrl: 'https://github.com/xkinput/KeyTao/releases/tag/v1.4.11',
      notification: {
        sent: true,
        status: 'sent',
        sentGroups: ['10001'],
        failedGroups: [],
      },
    })
    expect(service.createAndPushTag).toHaveBeenCalledWith('v1.4.11', '版本更新说明', 'abc1234')
    expect(service.getReleaseSummarySinceTag).toHaveBeenCalledWith('v1.4.10', 'abc1234')
    expect(fetchMock).toHaveBeenCalledWith(
      'http://bot.test/api/keytao/releases/notify',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer secret-bot-key',
        },
        redirect: 'error',
      })
    )
    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body as string)
    expect(sentBody).toEqual({
      tagName: 'v1.4.11',
      previousTag: 'v1.4.10',
      releaseUrl: 'https://github.com/xkinput/KeyTao/releases/tag/v1.4.11',
      message: '版本更新说明',
      commits: ['feat: 新增词条优化'],
      contributors: ['Rea'],
      operator: 'Rea',
      source: 'manual_tag',
    })
  })

  it('still succeeds when bot notification fails', async () => {
    const service = {
      getLatestVersionTag: vi.fn().mockResolvedValue('v1.4.10'),
      getLatestCommitSha: vi.fn().mockResolvedValue('abc1234'),
      createAndPushTag: vi.fn().mockResolvedValue(undefined),
      getReleaseUrl: vi.fn().mockReturnValue('https://github.com/xkinput/KeyTao/releases/tag/v1.4.11'),
      getReleaseSummarySinceTag: vi.fn().mockRejectedValue(new Error('compare rate limit')),
    }
    createGithubSyncServiceMock.mockReturnValue(service)
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ detail: 'QQ 机器人未连接或群消息发送失败' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      })
    )

    const res = await POST(makeRequest({ tagName: 'v1.4.11' }))
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(json.success).toBe(true)
    expect(json.tagName).toBe('v1.4.11')
    expect(json.notification).toEqual({
      sent: false,
      status: 'failed',
      reason: 'QQ 机器人未连接或群消息发送失败',
    })
  })

  it('skips bot call when notifyGroup is false', async () => {
    const service = {
      getLatestVersionTag: vi.fn().mockResolvedValue('v1.4.10'),
      getLatestCommitSha: vi.fn().mockResolvedValue('abc1234'),
      createAndPushTag: vi.fn().mockResolvedValue(undefined),
      getReleaseUrl: vi.fn().mockReturnValue('https://github.com/xkinput/KeyTao/releases/tag/v1.4.11'),
      getReleaseSummarySinceTag: vi.fn(),
    }
    createGithubSyncServiceMock.mockReturnValue(service)

    const res = await POST(makeRequest({ tagName: 'v1.4.11', notifyGroup: false }))
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(json.notification).toEqual({
      sent: false,
      status: 'skipped',
      reason: '未开启群公告通知',
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(service.getReleaseSummarySinceTag).not.toHaveBeenCalled()
  })

  it('rejects invalid tag format before touching GitHub or bot', async () => {
    const res = await POST(makeRequest({ tagName: '1.4.11' }))
    expect(res.status).toBe(400)
    expect(createGithubSyncServiceMock).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
