import { Prisma } from '@prisma/client'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as GET_ADMIN } from '../../admin/sponsors/route'
import { GET, POST } from '../route'
import { PATCH } from './route'

const { getSession, findUser, create, update, findMany } = vi.hoisted(() => ({
  getSession: vi.fn(), findUser: vi.fn(), create: vi.fn(), update: vi.fn(), findMany: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ getSession }))
vi.mock('@/lib/prisma', () => ({
  prisma: { user: { findUnique: findUser }, sponsor: { create, update, findMany } },
}))

function createSponsor(userId: unknown) {
  return POST(new NextRequest('http://localhost/api/sponsors', {
    method: 'POST',
    body: JSON.stringify({ payerName: 'Payer', amount: 20, userId }),
  }))
}

function patchSponsor(userId: unknown) {
  return PATCH(new NextRequest('http://localhost/api/sponsors/7', {
    method: 'PATCH',
    body: JSON.stringify({ visible: false, userId }),
  }), { params: Promise.resolve({ id: '7' }) })
}

beforeEach(() => {
  vi.resetAllMocks()
  getSession.mockResolvedValue({ id: 1 })
  findUser.mockResolvedValue({ roles: [{ value: 'R:ROOT' }] })
  create.mockResolvedValue({ id: 7, userId: 42 })
  update.mockResolvedValue({ id: 7, userId: 42 })
})

describe('sponsor account links', () => {
  it.each([
    ['create', createSponsor, create, 201],
    ['update', patchSponsor, update, 200],
  ] as const)('%s connects a user', async (_action, run, write, status) => {
    const response = await run(42)
    expect(response.status).toBe(status)
    expect(await response.json()).toMatchObject({ userId: 42 })
    expect(write).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ user: { connect: { id: 42 } } }),
    }))
  })

  it.each([null, ''])('accepts %j as no association', async userId => {
    create.mockResolvedValue({ id: 7, userId: null })
    update.mockResolvedValue({ id: 7, userId: null })
    expect(await (await createSponsor(userId)).json()).toMatchObject({ userId: null })
    expect(create.mock.calls[0][0].data).not.toHaveProperty('user')
    expect(await (await patchSponsor(userId)).json()).toMatchObject({ userId: null })
    expect(update).toHaveBeenCalledWith({ where: { id: 7 }, data: { user: { disconnect: true }, visible: false } })
  })

  it('preserves the link when an existing caller omits userId', async () => {
    expect((await patchSponsor(undefined)).status).toBe(200)
    expect(update).toHaveBeenCalledWith({ where: { id: 7 }, data: { visible: false } })
  })

  it.each(['42', 0, -1, 1.5, 2_147_483_648, true])('rejects invalid user ID %j', async userId => {
    expect((await createSponsor(userId)).status).toBe(400)
    expect((await patchSponsor(userId)).status).toBe(400)
    expect(create).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('returns 404 when the relation target is missing', async () => {
    const error = new Prisma.PrismaClientKnownRequestError('Missing relation target', {
      code: 'P2025', clientVersion: 'test',
    })
    create.mockRejectedValue(error)
    update.mockRejectedValue(error)
    expect((await createSponsor(99)).status).toBe(404)
    expect((await patchSponsor(99)).status).toBe(404)
  })

  it.each([{ roles: [] }, { roles: [{ value: 'R:MANAGER' }] }])('denies access without the root role ($roles)', async ({ roles }) => {
    findUser.mockResolvedValue({ roles })
    expect((await createSponsor(42)).status).toBe(403)
    expect((await patchSponsor(42)).status).toBe(403)
    expect((await GET_ADMIN()).status).toBe(403)
    expect(create).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    expect(findMany).not.toHaveBeenCalled()
  })

  it('includes a user summary in the root-only list', async () => {
    const user = { id: 42, name: 'name', nickname: 'nickname', qqId: 'qq', telegramId: 'tg' }
    findMany.mockResolvedValue([{ id: 7, userId: 42, user }])
    const response = await GET_ADMIN()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual([{ id: 7, userId: 42, user }])
    expect(findMany).toHaveBeenCalledWith({
      orderBy: { createdAt: 'desc' },
      include: { user: { select: { id: true, name: true, nickname: true, qqId: true, telegramId: true } } },
    })
  })

  it('keeps the public response restricted to public sponsor fields', async () => {
    const createdAt = new Date('2026-01-01T00:00:00Z')
    getSession.mockResolvedValue(null)
    findMany.mockResolvedValue([{
      id: 7, payerName: 'Payer', remark: 'Public name', amount: 20, message: null,
      channel: 'wechat', createdAt, userId: 42,
      user: { name: 'private', email: 'private', qqId: 'private', telegramId: 'private', password: 'private' },
    }])
    const response = await GET()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual([{
      id: 7, displayName: 'Public name', amount: 20, message: null,
      channel: 'wechat', createdAt: createdAt.toISOString(),
    }])
    const query = findMany.mock.calls[0][0]
    expect(query.where).toEqual({ visible: true })
    expect(query.select).not.toHaveProperty('userId')
    expect(query.select).not.toHaveProperty('user')
  })
})
