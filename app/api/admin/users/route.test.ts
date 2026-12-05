import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET, POST } from './route'

const { getSession, findUser, findUsers } = vi.hoisted(() => ({
  getSession: vi.fn(),
  findUser: vi.fn(),
  findUsers: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ getSession }))
vi.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: findUser, findMany: findUsers } } }))

const user = { id: 42, name: 'keytao', nickname: '键道', qqId: '1234', telegramId: '5678' }

function search(query: string) {
  return POST(new NextRequest('http://localhost/api/admin/users', {
    method: 'POST',
    body: JSON.stringify({ query }),
  }))
}

beforeEach(() => {
  vi.resetAllMocks()
  getSession.mockResolvedValue({ id: 1 })
  findUser.mockResolvedValue({ roles: [{ value: 'R:MANAGER' }] })
  findUsers.mockResolvedValue([user])
})

describe('/api/admin/users', () => {
  it('returns platform bindings in the administrator list', async () => {
    const response = await GET()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ users: [user] })
    expect(findUsers).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({ qqId: true, telegramId: true }),
    }))
  })

  it('searches names and exact IDs with a bounded summary projection', async () => {
    const response = await search(' 42 ')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ users: [user] })
    expect(findUsers).toHaveBeenCalledWith({
      where: { OR: [
        { name: { contains: '42', mode: 'insensitive' } },
        { nickname: { contains: '42', mode: 'insensitive' } },
        { qqId: '42' },
        { telegramId: '42' },
        { id: 42 },
      ] },
      select: { id: true, name: true, nickname: true, qqId: true, telegramId: true },
      orderBy: { id: 'asc' },
      take: 20,
    })
  })

  it('escapes search wildcards and rejects empty queries', async () => {
    expect((await search(' ')).status).toBe(400)
    expect(findUsers).not.toHaveBeenCalled()
    expect((await search('a%_')).status).toBe(200)
    expect(findUsers).toHaveBeenCalledWith(expect.objectContaining({
      where: { OR: expect.arrayContaining([{ name: { contains: 'a\\%\\_', mode: 'insensitive' } }]) },
    }))
  })

  it('denies both list and search to non-admin users', async () => {
    findUser.mockResolvedValue({ roles: [] })
    expect((await GET()).status).toBe(403)
    expect((await search('42')).status).toBe(403)
    expect(findUsers).not.toHaveBeenCalled()
  })
})
