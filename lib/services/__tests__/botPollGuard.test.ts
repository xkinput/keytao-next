import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { headersMock, listQueueMock } = vi.hoisted(() => ({
  headersMock: vi.fn(),
  listQueueMock: vi.fn(),
}))

vi.mock('next/headers', () => ({ headers: headersMock }))
vi.mock('@/lib/services/batchBotReviewService', () => ({
  listMiaomiaoAutoReviewQueue: listQueueMock,
}))

import { GET } from '@/app/api/bot/auto-review/queue/route'
import { isDatabaseUnavailableError, resetBotPollGuard } from '../botPollGuard'

describe('botPollGuard and auto-review queue protection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetBotPollGuard()
    vi.stubEnv('BOT_API_TOKEN', 'test-bot-token')
    headersMock.mockResolvedValue(new Headers({ 'x-bot-token': 'test-bot-token' }))
  })

  afterEach(() => {
    resetBotPollGuard()
    vi.unstubAllEnvs()
  })

  it('recognizes Neon quota and Prisma connectivity failures as DB unavailable', () => {
    expect(
      isDatabaseUnavailableError({
        code: 'P2010',
        meta: { code: '53000', message: 'Your account or project has exceeded the quota.' },
      }),
    ).toBe(true)
    expect(isDatabaseUnavailableError(new Error('ERROR: Your account or project has exceeded the quota.'))).toBe(true)
    expect(isDatabaseUnavailableError({ code: 'P1001', message: "Can't reach database server" })).toBe(true)
    expect(isDatabaseUnavailableError(new Error('invalid input syntax'))).toBe(false)
  })

  it('caches empty queue responses without hitting Neon again during the cooldown window', async () => {
    vi.stubEnv('BOT_POLL_EMPTY_CACHE_MS', '900000')
    listQueueMock.mockResolvedValueOnce({ batchId: null, items: [] })

    const first = await GET(new NextRequest('http://localhost/api/bot/auto-review/queue?limit=12'))
    expect(first.status).toBe(200)
    expect(first.headers.get('X-Next-Poll-Seconds')).toBe('1800')
    expect(await first.json()).toEqual({ success: true, batchId: null, items: [] })

    const second = await GET(new NextRequest('http://localhost/api/bot/auto-review/queue?limit=12'))
    expect(second.status).toBe(200)
    expect(second.headers.get('X-Auto-Review-Cache')).toBe('hit')
    expect(await second.json()).toEqual({ success: true, batchId: null, items: [] })
    expect(listQueueMock).toHaveBeenCalledTimes(1)
  })

  it('opens a 503 circuit breaker with Retry-After when Neon returns quota exceeded', async () => {
    vi.stubEnv('BOT_POLL_ERROR_COOLDOWN_MS', '900000')
    listQueueMock.mockRejectedValueOnce({
      code: 'P2010',
      meta: { code: '53000', message: 'Your account or project has exceeded the quota.' },
    })

    const first = await GET(new NextRequest('http://localhost/api/bot/auto-review/queue?limit=12'))
    expect(first.status).toBe(503)
    expect(Number(first.headers.get('Retry-After'))).toBeGreaterThanOrEqual(895)

    const second = await GET(new NextRequest('http://localhost/api/bot/auto-review/queue?limit=12'))
    expect(second.status).toBe(503)
    expect(second.headers.get('X-Auto-Review-Cache')).toBe('circuit-open')
    expect(Number(second.headers.get('Retry-After'))).toBeGreaterThanOrEqual(895)
    expect(listQueueMock).toHaveBeenCalledTimes(1)
  })
})
