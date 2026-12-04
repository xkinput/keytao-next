import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as postComment } from './[id]/comments/route'
import { POST as postIssue } from './route'

const { consumeRateLimit, createIssue, createComment, findIssue } = vi.hoisted(() => ({
  consumeRateLimit: vi.fn<typeof import('@/lib/sharedRateLimit').consumeRateLimit>(),
  createIssue: vi.fn(),
  createComment: vi.fn(),
  findIssue: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ getSession: async () => ({ id: 42 }) }))
vi.mock('@/lib/prisma', () => ({
  prisma: { issue: { create: createIssue, findUnique: findIssue }, comment: { create: createComment } },
}))
vi.mock('@/lib/sharedRateLimit', () => ({ consumeRateLimit }))

function request(path: string, body: Record<string, string>) {
  return new NextRequest(`http://localhost/api/${path}`, { method: 'POST', body: JSON.stringify(body) })
}

describe.each([
  {
    route: 'issues',
    key: 'issue:42',
    limit: 10,
    failure: '创建 issue 失败',
    post: () => postIssue(request('issues', { title: 'Title', content: 'Content' })),
  },
  {
    route: 'issues/[id]/comments',
    key: 'comment:42',
    limit: 30,
    failure: '创建评论失败',
    post: () => postComment(request('issues/1/comments', { content: 'Content' }), {
      params: Promise.resolve({ id: '1' }),
    }),
  },
])('POST /api/$route rate limit', ({ key, limit, failure, post }) => {
  beforeEach(() => vi.resetAllMocks())

  it('blocks quota exhaustion with Retry-After before writing', async () => {
    consumeRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterMs: 1500, count: limit + 1 })

    const response = await post()
    expect(response.status).toBe(429)
    expect(await response.json()).toEqual({ error: '请求过于频繁' })
    expect(response.headers.get('Retry-After')).toBe('2')
    expect(consumeRateLimit).toHaveBeenCalledExactlyOnceWith(key, { limit, windowMs: 600_000 })
    expect(createIssue).not.toHaveBeenCalled()
    expect(createComment).not.toHaveBeenCalled()
  })

  it('returns 503 without writing when the limiter fails', async () => {
    consumeRateLimit.mockRejectedValueOnce(new Error('Database unavailable'))

    const response = await post()
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: failure })
    expect(createIssue).not.toHaveBeenCalled()
    expect(createComment).not.toHaveBeenCalled()
  })
})
