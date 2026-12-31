import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  consumeRateLimit: vi.fn(),
  findSubscription: vi.fn(),
  findPackages: vi.fn(),
}))

vi.mock('@/lib/auth', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/auth')>(),
  getSession: mocks.getSession,
}))
vi.mock('@/lib/sharedRateLimit', () => ({ consumeRateLimit: mocks.consumeRateLimit }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    userSubscription: { findUnique: mocks.findSubscription },
    schemePackage: { findMany: mocks.findPackages },
  },
}))

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getSession.mockResolvedValue({ id: 7, name: 'testuser' })
  mocks.consumeRateLimit.mockResolvedValue({ allowed: true, retryAfterMs: 0, count: 1 })
})

describe('GET /api/user/cloud-usage', () => {
  it('returns a cloud-usage-specific 500 error message on unexpected failures', async () => {
    mocks.findSubscription.mockRejectedValue(new Error('db down'))
    mocks.findPackages.mockResolvedValue([])
    const { GET } = await import('./route')
    const res = await GET()
    expect(res.status).toBe(500)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.json() as { error: string }
    expect(body.error).toBe('获取云同步用量失败，请稍后重试')
    expect(body.error).not.toContain('输入记忆')
  })
})
