import { NextRequest } from 'next/server'
import { expect, it, vi } from 'vitest'
import { POST } from './route'

const { findLinkKey, tx } = vi.hoisted(() => ({
  findLinkKey: vi.fn(),
  tx: {
    linkKey: { update: vi.fn(), updateMany: vi.fn() },
    user: { update: vi.fn() },
  },
}))

vi.mock('@/lib/botAuth', () => ({ verifyBotToken: async () => true }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    linkKey: { findFirst: findLinkKey, update: tx.linkKey.update },
    user: { findFirst: async () => null, update: tx.user.update },
    $transaction: async (operation: ((client: typeof tx) => Promise<unknown>) | unknown[]) =>
      typeof operation === 'function' ? operation(tx) : Promise.all(operation),
  },
}))

function verify(platformId: string) {
  return POST(new NextRequest('http://localhost/api/auth/link/verify', {
    method: 'POST',
    body: JSON.stringify({ key: 'ABC234', platform: 'qq', platformId }),
  }))
}

it('rejects the second concurrent consumption of a link code', async () => {
  findLinkKey.mockResolvedValue({
    id: 'link-key',
    expiresAt: new Date(Date.now() + 60_000),
    userId: 1,
    user: { id: 1, name: 'Test user', nickname: null, qqId: null, telegramId: null },
  })
  tx.linkKey.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 })

  const responses = await Promise.all([verify('10001'), verify('10002')])

  expect(responses.map(({ status }) => status).sort()).toEqual([200, 404])
  expect(await responses.find(({ status }) => status === 404)?.json()).toEqual({
    success: false,
    message: '绑定码不存在或已使用',
  })
  expect(tx.user.update).toHaveBeenCalledTimes(1)
  expect(tx.linkKey.updateMany).toHaveBeenCalledTimes(2)
  expect(tx.linkKey.updateMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { id: 'link-key', isUsed: false, expiresAt: { gt: expect.any(Date) } },
  }))
})
