import { expect, it, vi } from 'vitest'
import { POST } from './route'

const { randomInt } = vi.hoisted(() => ({ randomInt: vi.fn<(max: number) => number>() }))

vi.mock('node:crypto', () => ({ randomInt }))
vi.mock('@/lib/auth', () => ({ getSession: async () => ({ id: 1 }) }))
vi.mock('@/lib/rateLimit', () => ({ checkRateLimit: () => ({ allowed: true, retryAfterMs: 0 }) }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    linkKey: {
      deleteMany: vi.fn(),
      create: async ({ data }: { data: { key: string; expiresAt: Date } }) => data,
    },
  },
}))

it('uses crypto randomness for every character of a link code', async () => {
  randomInt.mockReturnValue(31)

  const response = await POST()

  expect(response.status).toBe(200)
  expect(randomInt.mock.calls).toEqual([[32], [32], [32], [32], [32], [32]])
  expect(await response.json()).toMatchObject({ key: '999999' })
})
