/**
 * keytao-bot API contract — 改这里前先同步 keytao-bot。
 *
 * keytao-bot (github: keytao-org/keytao-bot, main@f06c4cb) calls the endpoints
 * below and reads exactly the fields / status codes asserted here. A failing
 * test means a bot-visible change: update keytao-bot first (or in the same
 * release), then adjust the expectation. 2026-12-05: making draft batches
 * session-only on a route the bot used (7b0f68c) broke bot submit for ~15h.
 *
 * Only bot-read fields are locked; extra response fields are free to change.
 * The bot never holds a browser session, so every test runs with
 * `getSession() === null`. Auth runs through the real `verifyBotToken` /
 * `requireVerifiedBotUser`; only `next/headers`, the platform resolver, Prisma
 * and outbound network/AI services are mocked.
 *
 * Bot call sites (keytao_bot/…):
 *   POST   /api/auth/link/verify                     plugins/account_bind.py:227
 *   GET    /api/bot/auto-review/queue                plugins/auto_review_scheduler.py:145
 *   POST   /api/bot/batches/{id}/auto-review         plugins/auto_review_scheduler.py:109, skills/keytao-draft/tools.py:2191
 *   POST   /api/bot/sync-to-github/auto              plugins/github_sync_scheduler.py:87
 *   GET    /api/bot/drafts/idle                      plugins/openai_chat.py:3644
 *   GET    /api/bot/batches/{id}                     plugins/chat_commands.py:8135 (submit authorship check)
 *   GET    /api/bot/batches/latest-draft             skills/keytao-draft/tools.py:1281, utils/word_discovery.py:1809
 *   GET    /api/bot/batches/latest-draft/items       skills/keytao-draft/tools.py:3448, skills/keytao-review/tools.py:273,
 *                                                    utils/word_discovery.py:1601, utils/completed_draft_undo.py:130
 *   GET    /api/bot/batches/{id}/preview             skills/keytao-draft/tools.py:2982
 *   GET    /api/bot/batches/recall                   skills/keytao-draft/tools.py:3159
 *   POST   /api/bot/batches/recall                   skills/keytao-draft/tools.py:3285, utils/word_discovery.py:1706
 *   POST   /api/bot/batches/{id}/submit              skills/keytao-draft/tools.py:2747, utils/word_discovery.py:1965, :2000
 *   POST   /api/bot/batches/{id}/auto-approve        skills/keytao-draft/tools.py:2372, utils/word_discovery.py:2144
 *   POST   /api/bot/batches/{id}/community-approve   skills/keytao-draft/tools.py:2477
 *   POST   /api/bot/pull-requests/batch-draft        skills/keytao-draft/tools.py:5139, utils/word_discovery.py:1836, :1871
 *   DELETE /api/bot/pull-requests/batch-draft        skills/keytao-draft/tools.py:5361, utils/word_discovery.py:1659
 *   POST   /api/bot/pull-requests/batch              skills/keytao-draft/tools.py:1819, :5536, utils/completed_draft_undo.py:431
 *   PATCH  /api/bot/pull-requests/{id}               skills/keytao-draft/tools.py:4025
 *   DELETE /api/bot/pull-requests/{id}               skills/keytao-draft/tools.py:4529
 *   POST   /api/bot/phrases/by-word/batch            skills/keytao-draft/tools.py:1587, skills/keytao-lookup/tools.py:689, utils/keytao_review.py:2076
 *   POST   /api/bot/phrases/by-code/batch            skills/keytao-draft/tools.py:1625, skills/keytao-lookup/tools.py:635, utils/keytao_review.py:2045
 *   GET    /api/bot/phrases/encode                   skills/keytao-lookup/tools.py:813
 *   POST   /api/bot/user/find                        skills/keytao-draft/tools.py:3562, utils/user_resolver.py:51
 *   POST   /api/bot/evidence/fetch                   utils/keytao_review.py:892
 *   GET    /api/phrases/encode                       skills/keytao-draft/tools.py:1351, utils/keytao_review.py:1974
 *   GET    /api/phrases/infer                        skills/keytao-draft/tools.py:1352, skills/keytao-lookup/tools.py:814
 *   GET    /api/phrases/by-word                      utils/completed_draft_undo.py:413, utils/phrase_history.py:154
 *   GET    /api/phrases/context                      utils/phrase_history.py:155
 *   GET    /api/phrases/by-code                      deletion fill rule (prefix count of longer codes; bot caller pending)
 *   GET    /api/phrases/history                      utils/phrase_history.py:157
 *   GET    /api/install/latest-release               utils/dictionary_status.py:145
 *   GET    /api/sync-to-github/tasks                 utils/dictionary_status.py:147
 *   GET    /api/batches                              skills/keytao-draft/tools.py:3645, utils/dictionary_status.py:149
 *   GET    /api/batches/{id}                         skills/keytao-draft/tools.py:3709
 */
import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'
import { PhraseType, SyncTaskStatus } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  headers: new Headers(),
  boundUser: null as null | { id: number; name: string; nickname: string | null },
}))

const db = vi.hoisted(() => {
  const fns = new Map<string, ReturnType<typeof vi.fn>>()
  const defaultFor = (method: string) => {
    if (method === 'findMany' || method === 'groupBy' || method === '$queryRaw') return async () => []
    if (method === 'count') return async () => 0
    if (method === 'updateMany' || method === 'deleteMany') return async () => ({ count: 0 })
    return async () => null
  }
  const fn = (key: string) => {
    let mock = fns.get(key)
    if (!mock) {
      mock = vi.fn(defaultFor(key.split('.').pop()!))
      fns.set(key, mock)
    }
    return mock
  }
  // `then` stays undefined so an async function may return a model delegate.
  const model = (name: string) => new Proxy({}, {
    get: (_t, method) => method === 'then' ? undefined : fn(`${name}.${String(method)}`),
  })
  const client: Record<string, unknown> = new Proxy({}, {
    get: (_t, prop) => {
      const key = String(prop)
      if (key === 'then') return undefined
      if (key === '$transaction') {
        return async (arg: unknown) => typeof arg === 'function'
          ? (arg as (tx: unknown) => unknown)(client)
          : Promise.all(arg as unknown[])
      }
      return key.startsWith('$') ? fn(key) : model(key)
    },
  })
  const reset = () => fns.forEach((mock, key) => {
    mock.mockReset()
    mock.mockImplementation(defaultFor(key.split('.').pop()!))
  })
  return { client, fn, reset }
})

vi.mock('next/headers', () => ({
  headers: async () => state.headers,
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined, delete: () => undefined }),
}))
vi.mock('@/lib/auth', () => ({ getSession: vi.fn(async () => null) }))
vi.mock('@/lib/prisma', () => ({ prisma: db.client }))
vi.mock('@/lib/botUserResolver', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/botUserResolver')>(),
  resolveUserByPlatform: vi.fn(async () => state.boundUser),
}))
// Offline guarantees: zdic lookups fail fast, GitHub sync is unreachable.
vi.mock('https', async () => {
  const { EventEmitter } = await import('node:events')
  // Every zdic page answers 404 (absent) at once, so the encoder uses its local fallback.
  const get = (_url: unknown, _options: unknown, callback?: (response: unknown) => void) => {
    const request = Object.assign(new EventEmitter(), { setTimeout: () => undefined, destroy: () => undefined, end: () => undefined })
    const response = Object.assign(new EventEmitter(), { statusCode: 404, headers: {}, resume: () => undefined, setEncoding: () => undefined })
    queueMicrotask(() => callback?.(response))
    return request
  }
  return { get, request: get, default: { get, request: get } }
})
vi.mock('@/lib/services/githubSync', () => ({
  createGithubSyncService: () => { throw new Error('GitHub is offline in contract tests') },
}))

const BOT_TOKEN = 'contract-bot-token'
const OWNER = { id: 42, name: 'owner', nickname: '主人' }
const HEX64 = /^[0-9a-f]{64}$/

/** JSON integer, as the bot checks `type(x) is int`. */
const int = { asymmetricMatch: (value: unknown) => Number.isInteger(value), toString: () => 'Integer' }
const intOrNull = { asymmetricMatch: (value: unknown) => value === null || Number.isInteger(value), toString: () => 'Integer|null' }
const hex64 = { asymmetricMatch: (value: unknown) => typeof value === 'string' && HEX64.test(value), toString: () => 'Hex64' }

function expectKeys(value: unknown, keys: string[]) {
  expect(value).toBeTypeOf('object')
  expect(Object.keys(value as object)).toEqual(expect.arrayContaining(keys))
}

function asBot(withToken = true) {
  state.headers = new Headers(withToken ? { 'x-bot-token': BOT_TOKEN } : {})
}

function req(method: string, path: string, body?: unknown) {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: { ...(withBotHeader()), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

function withBotHeader(): Record<string, string> {
  const token = state.headers.get('x-bot-token')
  return token ? { 'x-bot-token': token } : {}
}

const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) })

async function json(responsePromise: Promise<Response> | Response) {
  const response = await responsePromise
  return { status: response.status, body: await response.json() }
}

beforeEach(() => {
  db.reset()
  process.env.BOT_API_TOKEN = BOT_TOKEN
  state.boundUser = { ...OWNER }
  asBot()
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network is offline in contract tests') }))
})

describe('bot-only lookup endpoints (X-Bot-Token)', () => {
  it('POST /api/auth/link/verify: success + userName/userNickname; errors carry message', async () => {
    const { POST } = await import('./auth/link/verify/route')
    db.fn('linkKey.findFirst').mockResolvedValue({
      id: 1, key: 'ABC234', userId: OWNER.id, isUsed: false, expiresAt: new Date(Date.now() + 60_000),
      user: { id: OWNER.id, name: OWNER.name, nickname: OWNER.nickname, qqId: null, telegramId: null },
    })
    db.fn('linkKey.updateMany').mockResolvedValue({ count: 1 })
    const ok = await json(POST(req('POST', '/api/auth/link/verify', { key: 'ABC234', platform: 'qq', platformId: '10001' })))
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ success: true, userName: OWNER.name, userNickname: OWNER.nickname })

    db.fn('linkKey.findFirst').mockResolvedValue(null)
    const missing = await json(POST(req('POST', '/api/auth/link/verify', { key: 'ABC234', platform: 'qq', platformId: '10001' })))
    expect(missing.status).not.toBe(200)
    expect(missing.body).toMatchObject({ success: false, message: expect.any(String) })
  })

  it('POST /api/bot/user/find: found user.id is an int; unbound is 404 {found:false}', async () => {
    const { POST } = await import('./bot/user/find/route')
    db.fn('user.findFirst').mockResolvedValue({ id: OWNER.id, name: OWNER.name, nickname: null, email: null, createAt: new Date(), roles: [] })
    const found = await json(POST(req('POST', '/api/bot/user/find', { platform: 'qq', platformId: '10001' })))
    expect(found.status).toBe(200)
    expect(found.body).toMatchObject({ found: true, user: { id: int } })

    db.fn('user.findFirst').mockResolvedValue(null)
    const missing = await json(POST(req('POST', '/api/bot/user/find', { platform: 'qq', platformId: '10001' })))
    expect(missing.status).toBe(404)
    expect(missing.body).toMatchObject({ found: false })
  })

  it('POST /api/bot/phrases/by-word/batch and by-code/batch: results[].phrases[] carry word/code/weight/type/remark', async () => {
    const phrase = { word: '键道', code: 'jdao', weight: 10, type: 'Phrase', remark: null }
    db.fn('phrase.findMany').mockResolvedValue([phrase])
    const byWord = await import('./bot/phrases/by-word/batch/route')
    const words = await json(byWord.POST(req('POST', '/api/bot/phrases/by-word/batch', { words: ['键道'] })))
    expect(words.status).toBe(200)
    expect(words.body).toMatchObject({ success: true, results: [{ word: '键道', phrases: [{ ...phrase, weight: int }] }] })
    expectKeys(words.body.results[0].phrases[0], ['remark'])

    const byCode = await import('./bot/phrases/by-code/batch/route')
    const codes = await json(byCode.POST(req('POST', '/api/bot/phrases/by-code/batch', { codes: ['jdao'] })))
    expect(codes.status).toBe(200)
    expect(codes.body).toMatchObject({ success: true, results: [{ code: 'jdao', phrases: [{ ...phrase, weight: int }] }] })
    expectKeys(codes.body.results[0].phrases[0], ['remark'])

    asBot(false)
    const denied = await json(byCode.POST(req('POST', '/api/bot/phrases/by-code/batch', { codes: ['jdao'] })))
    expect(denied.status).toBe(401)
    expect(denied.body).toMatchObject({ success: false })
  })

  it('GET /api/bot/drafts/idle: drafts[] rows keep the fields the idle reminder reads', async () => {
    const { GET } = await import('./bot/drafts/idle/route')
    db.fn('$queryRaw').mockResolvedValue([{
      batchId: 'batch-idle', creatorQqId: '10001', itemCount: 2, contentVersion: 3,
      lastModifiedAt: new Date('2026-12-01T00:00:00Z'),
    }])
    const { status, body } = await json(GET(req('GET', '/api/bot/drafts/idle?idleMinutes=20&limit=10')))
    expect(status).toBe(200)
    expect(body).toMatchObject({
      success: true,
      drafts: [{
        batchId: 'batch-idle', creatorQqId: '10001', itemCount: int, contentVersion: int,
        lastModifiedAt: '2026-12-01T00:00:00.000Z', batchUrl: expect.stringContaining('/batch/batch-idle'),
      }],
    })
  })

  it('GET /api/bot/auto-review/queue: success + batchId key + items[]{prId, digest}', async () => {
    const { GET } = await import('./bot/auto-review/queue/route')
    db.fn('$queryRaw').mockResolvedValueOnce([{
      id: 7, batchId: 'batch-q', createAt: new Date('2026-12-01T00:00:00Z'), remark: null,
      action: 'Create', word: '键道', oldWord: null, code: 'jdao', type: 'Phrase', weight: null,
    }])
    const { status, body } = await json(GET(req('GET', '/api/bot/auto-review/queue?limit=12')))
    expect(status).toBe(200)
    expect(body).toMatchObject({ success: true, batchId: 'batch-q', items: [{ prId: int, digest: expect.any(String) }] })

    db.fn('$queryRaw').mockResolvedValueOnce([])
    const empty = await json(GET(req('GET', '/api/bot/auto-review/queue?limit=12')))
    expect(empty.body.success).toBe(true)
    expectKeys(empty.body, ['batchId', 'items'])
  })

  it('POST /api/bot/sync-to-github/auto: pendingSyncBatches/releasedFailedBatches/message', async () => {
    const { POST } = await import('./bot/sync-to-github/auto/route')
    db.fn('batch.count').mockResolvedValue(3)
    const { status, body } = await json(POST(req('POST', '/api/bot/sync-to-github/auto', { threshold: 50 })))
    expect(status).toBe(200)
    expect(body).toMatchObject({ pendingSyncBatches: int, releasedFailedBatches: int, message: expect.any(String) })
  })

  it('POST /api/bot/evidence/fetch: found = {ok:true,status:200,text}; miss = {ok:false,status:404,text:""}, never a bare 404', async () => {
    const { POST } = await import('./bot/evidence/fetch/route')
    db.fn('botEvidenceCache.findUnique').mockResolvedValueOnce({ status: 'found', text: '释义', fetchedAt: new Date() })
    const found = await json(POST(req('POST', '/api/bot/evidence/fetch', { sourceId: 'handian', word: '键道' })))
    expect(found.status).toBe(200)
    expect(found.body).toEqual({ ok: true, status: 200, text: '释义' })

    db.fn('botEvidenceCache.findUnique').mockResolvedValueOnce({ status: 'absent', text: null, fetchedAt: new Date() })
    const miss = await json(POST(req('POST', '/api/bot/evidence/fetch', { sourceId: 'handian', word: '键道' })))
    // The bot accepts the miss body on HTTP 200 or 404; a 404 without it means "route missing".
    expect([200, 404]).toContain(miss.status)
    expect(miss.body).toEqual({ ok: false, status: 404, text: '' })

    // Upstream down (cache miss, network fails): HTTP 502 tells the bot "temporary", not "absent".
    const down = await json(POST(req('POST', '/api/bot/evidence/fetch', { sourceId: 'handian', word: '键道' })))
    expect(down.status).toBe(502)
    expect(down.body).toEqual({ ok: false, status: 502, text: '' })
  })
})

describe('public encode endpoints', () => {
  const encodeShape = {
    codes: expect.any(Array),
    altCodes: expect.any(Array),
    chars: expect.arrayContaining([expect.objectContaining({
      char: expect.any(String), pinyins: expect.any(Array), phoneticCode: expect.any(String),
    })]),
    flyKeyVariants: expect.any(Array),
  }

  it('GET /api/phrases/encode: codes/altCodes/chars/flyKeyVariants + requestedCodeAnalysis', async () => {
    const { GET } = await import('./phrases/encode/route')
    const { status, body } = await json(GET(req('GET', `/api/phrases/encode?word=${encodeURIComponent('键道')}&code=jdao`)))
    expect(status).toBe(200)
    expect(body).toMatchObject(encodeShape)
    expectKeys(body.chars[0], ['shapeCode', 'fullCode', 'pinyin'])
    expect(body.requestedCodeAnalysis).toBeTypeOf('object')
  })

  it('GET /api/bot/phrases/encode: codes (bot token)', async () => {
    const { GET } = await import('./bot/phrases/encode/route')
    const { status, body } = await json(GET(req('GET', `/api/bot/phrases/encode?word=${encodeURIComponent('键道')}`)))
    expect(status).toBe(200)
    expect(body).toMatchObject(encodeShape)
  })

  it('GET /api/phrases/infer: works without a session and returns codes/altCodes', async () => {
    const { GET } = await import('./phrases/infer/route')
    const { status, body } = await json(GET(req('GET', `/api/phrases/infer?word=${encodeURIComponent('键道')}`)))
    expect(status).toBe(200)
    expect(body).toMatchObject({ codes: expect.any(Array), altCodes: expect.any(Array) })
  })
})

describe('public phrase/status endpoints (no session)', () => {
  it('GET /api/phrases/by-word: phrases[] expose the target-fingerprint inputs and pagination.totalPages', async () => {
    const { GET } = await import('./phrases/by-word/route')
    const row = { id: 9, word: '键道', code: 'jdao', weight: 10, type: 'Phrase', remark: '常用', user: { id: OWNER.id, name: OWNER.name, nickname: null } }
    db.fn('phrase.findMany').mockResolvedValue([row])
    db.fn('phrase.count').mockResolvedValue(1)
    const { status, body } = await json(GET(req('GET', `/api/phrases/by-word?word=${encodeURIComponent('键道')}&page=1`)))
    expect(status).toBe(200)
    expect(body).toMatchObject({
      phrases: [{ id: int, word: '键道', code: 'jdao', type: 'Phrase', weight: int, remark: '常用', user: { id: int } }],
      pagination: { total: int, totalPages: int },
    })

    // completed_draft_undo._restore_targets_unchanged rebuilds the server
    // fingerprint from this payload: sha256 over sorted-key compact JSON.
    const { createPhraseTargetFingerprint } = await vi.importActual<typeof import('@/lib/services/phraseTargetBinding')>(
      '@/lib/services/phraseTargetBinding',
    )
    const phrase = body.phrases[0]
    const botTarget: Record<string, unknown> = {
      id: phrase.id, word: phrase.word, code: phrase.code, type: phrase.type, weight: phrase.weight,
      remark: phrase.remark, status: 'Finish', userId: phrase.user.id,
    }
    const sortedCompactJson = JSON.stringify(Object.fromEntries(Object.keys(botTarget).sort().map(key => [key, botTarget[key]])))
    const botDigest = createHash('sha256').update(sortedCompactJson).digest('hex')
    expect(createPhraseTargetFingerprint({ ...row, status: 'Finish', userId: OWNER.id })).toBe(botDigest)
  })

  it('GET /api/phrases/context: at[]{word, code}', async () => {
    const { GET } = await import('./phrases/context/route')
    db.fn('phrase.findMany').mockResolvedValue([{ word: '键道', code: 'jdao', weight: 10 }])
    const { status, body } = await json(GET(req('GET', '/api/phrases/context?code=jdao&count=1')))
    expect(status).toBe(200)
    expect(body).toMatchObject({ at: [{ word: '键道', code: 'jdao' }] })
  })

  it('GET /api/phrases/history: entries[] with action/word/oldWord/code/status/createAt and batch{id,status}', async () => {
    const { GET } = await import('./phrases/history/route')
    const batch = {
      id: 'batch-h', description: '', status: 'Approved', createAt: new Date(), reviewedAt: new Date(),
      reviewNote: null, creator: null, reviewer: null, syncTask: null,
    }
    db.fn('pullRequest.findMany').mockResolvedValueOnce([{
      id: 5, action: 'Create', word: '键道', oldWord: null, code: 'jdao', type: 'Phrase', weight: 10, remark: null,
      status: 'Approved', createAt: new Date('2026-12-01T00:00:00Z'), user: null, batch,
    }])
    const { status, body } = await json(GET(req('GET', `/api/phrases/history?word=${encodeURIComponent('键道')}`)))
    expect(status).toBe(200)
    expect(body.entries).toHaveLength(1)
    expect(body.entries[0]).toMatchObject({
      action: 'Create', word: '键道', oldWord: null, code: 'jdao', status: 'Approved',
      createAt: '2026-12-01T00:00:00.000Z', batch: { id: 'batch-h', status: 'Approved' },
    })
  })

  it('GET /api/install/latest-release?platform=github: version/publishedAt/body/downloadUrl', async () => {
    const { GET } = await import('./install/latest-release/route')
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({
      tag_name: 'v1.2.3', name: 'v1.2.3', published_at: '2026-12-01T00:00:00Z', body: 'notes', assets: [],
    }), { status: 200 }))
    const { status, body } = await json(GET(req('GET', '/api/install/latest-release?platform=github')))
    expect(status).toBe(200)
    expect(body).toMatchObject({ version: 'v1.2.3', publishedAt: '2026-12-01T00:00:00Z', body: 'notes' })
    expectKeys(body, ['downloadUrl'])
  })

  it('GET /api/sync-to-github/tasks: tasks[] fields + every SyncTaskStatus is known to the bot', async () => {
    const { GET } = await import('./sync-to-github/tasks/route')
    db.fn('syncTask.findMany').mockResolvedValue([{
      id: 't1', status: 'Completed', progress: 100, message: null, error: null, githubPrUrl: 'https://github.com/x/y/pull/1',
      createAt: new Date('2026-12-01T00:00:00Z'), startedAt: null, completedAt: new Date('2026-12-01T01:00:00Z'),
      batches: [{ id: 'batch-s', description: '', creator: null, pullRequests: [{ id: 1, action: 'Create' }, { id: 2, action: 'Delete' }] }],
    }])
    db.fn('syncTask.count').mockResolvedValue(1)
    const { status, body } = await json(GET(req('GET', '/api/sync-to-github/tasks?page=1&pageSize=3')))
    expect(status).toBe(200)
    expect(body.tasks[0]).toMatchObject({
      status: 'Completed', createAt: '2026-12-01T00:00:00.000Z', completedAt: '2026-12-01T01:00:00.000Z',
      githubPrUrl: expect.any(String), totalStats: { add: int, change: int, delete: int },
      batches: [{ id: 'batch-s', totalPullRequests: int }],
    })
    // utils/dictionary_status.py:_SYNC_STATUS rejects the whole reply on an unknown status.
    const BOT_SYNC_STATUSES = ['Pending', 'Running', 'Completed', 'Failed', 'Cancelled']
    expect(BOT_SYNC_STATUSES).toEqual(expect.arrayContaining(Object.values(SyncTaskStatus)))
  })
})

function draftItemRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 11, userId: OWNER.id, action: 'Change', word: '键道', oldWord: '键盘', code: 'jdao', type: 'Phrase',
    remark: null, needsManualReview: false, weight: 3, status: 'Pending', createAt: new Date('2026-12-01T00:00:00Z'),
    conflictReason: null, hasConflict: false, targetPhraseId: 9, targetFingerprint: 'f'.repeat(64), appliedAt: null,
    ...overrides,
  }
}

function draftBatchRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'batch-draft', description: '键道助手草稿批次', createAt: new Date('2026-12-01T00:00:00Z'), contentVersion: 4,
    status: 'Draft', creatorId: OWNER.id, pullRequests: [draftItemRow()], ...overrides,
  }
}

describe('draft reads (X-Bot-Token + bound platform user, no session)', () => {
  it('GET /api/bot/batches/latest-draft: batchId string, null when there is no draft, 404 when unbound', async () => {
    const { GET } = await import('./bot/batches/latest-draft/route')
    const url = '/api/bot/batches/latest-draft?platform=qq&platformId=10001'
    db.fn('batch.findFirst').mockResolvedValueOnce({
      id: 'batch-draft', description: '键道助手草稿批次', createAt: new Date(), contentVersion: 4, _count: { pullRequests: 1 },
    })
    const found = await json(GET(req('GET', url)))
    expect(found.status).toBe(200)
    expect(found.body).toMatchObject({ success: true, batchId: 'batch-draft' })

    const none = await json(GET(req('GET', url)))
    expect(none.status).toBe(200)
    expect(none.body).toMatchObject({ success: true, batchId: null })

    state.boundUser = null
    expect((await GET(req('GET', url))).status).toBe(404)
  })

  it('GET /api/bot/batches/latest-draft/items: owner sees the draft without a session; undo fields are present', async () => {
    const { GET } = await import('./bot/batches/latest-draft/items/route')
    db.fn('batch.findFirst')
      .mockResolvedValueOnce({ id: 'batch-draft', description: '键道助手草稿批次', createAt: new Date(), contentVersion: 4, _count: { pullRequests: 1 } })
      .mockResolvedValueOnce(draftBatchRow())
    const { status, body } = await json(GET(req('GET', '/api/bot/batches/latest-draft/items?platform=qq&platformId=10001')))
    expect(status).toBe(200)
    expect(body).toMatchObject({ success: true, batchId: 'batch-draft', contentVersion: int, batchStatus: 'Draft', count: 1 })
    expect(body.items).toHaveLength(body.count)
    expect(body).not.toHaveProperty('itemsTruncationNotice')
    expect(body.items[0]).toMatchObject({
      id: int, action: 'Change', word: '键道', oldWord: '键盘', code: 'jdao', type: 'Phrase',
      needsManualReview: false, status: 'Pending', persistedWeight: 3, targetPhraseId: 9, targetFingerprint: 'f'.repeat(64),
    })
    expectKeys(body.items[0], ['weight', 'remark', 'persistedWeight', 'targetPhraseId', 'targetFingerprint'])
  })

  it('GET /api/bot/batches/latest-draft/items: null undo fields keep their keys; pinned batchId reads a Rejected draft', async () => {
    const { GET } = await import('./bot/batches/latest-draft/items/route')
    db.fn('batch.findFirst').mockResolvedValueOnce(draftBatchRow({
      status: 'Rejected',
      pullRequests: [draftItemRow({ action: 'Create', oldWord: null, weight: null, targetPhraseId: null, targetFingerprint: null })],
    }))
    const { status, body } = await json(GET(req('GET', '/api/bot/batches/latest-draft/items?platform=qq&platformId=10001&batchId=batch-draft')))
    expect(status).toBe(200)
    expect(body).toMatchObject({ batchStatus: 'Rejected' })
    expect(body.items[0]).toMatchObject({ persistedWeight: intOrNull, targetPhraseId: null, targetFingerprint: null })
    expectKeys(body.items[0], ['persistedWeight', 'targetPhraseId', 'targetFingerprint'])
  })

  it('GET /api/bot/batches/latest-draft/items: no draft = {batchId:null, contentVersion:0, items:[]}; unbound = 404', async () => {
    const { GET } = await import('./bot/batches/latest-draft/items/route')
    const empty = await json(GET(req('GET', '/api/bot/batches/latest-draft/items?platform=qq&platformId=10001')))
    expect(empty.status).toBe(200)
    expect(empty.body).toMatchObject({ success: true, batchId: null, contentVersion: 0, items: [] })

    state.boundUser = null
    expect((await GET(req('GET', '/api/bot/batches/latest-draft/items?platform=qq&platformId=10001'))).status).toBe(404)
  })

  it('GET /api/bot/batches/{id}: owner reads own Draft/Rejected batch without a session (submit authorship check)', async () => {
    const { GET } = await import('./bot/batches/[id]/route')
    const url = '/api/bot/batches/batch-draft?platform=qq&platformId=10001'
    const row = draftBatchRow()
    const stored = {
      id: row.id, contentVersion: row.contentVersion, status: 'Draft', creatorId: OWNER.id,
      pullRequests: [{ id: 11, userId: OWNER.id, word: '键道', oldWord: '键盘', code: 'jdao', action: 'Change', type: 'Phrase', weight: 3, remark: null }],
    }
    db.fn('batch.findUnique').mockResolvedValue(stored)
    const { status, body } = await json(GET(req('GET', url), params({ id: 'batch-draft' })))
    expect(status).toBe(200)
    expect(body.batch).toMatchObject({
      id: 'batch-draft', contentVersion: int, status: 'Draft', creatorId: int,
      pullRequests: [{ id: int, userId: int, action: 'Change', word: '键道', code: 'jdao', type: 'Phrase', oldWord: '键盘', remark: null }],
    })
    expect(body.batch.creatorId).toBeGreaterThan(0)

    db.fn('batch.findUnique').mockResolvedValueOnce({ ...stored, status: 'Rejected' })
    const rejected = await json(GET(req('GET', url), params({ id: 'batch-draft' })))
    expect(rejected.status).toBe(200)
    expect(rejected.body.batch.status).toBe('Rejected')

    state.boundUser = { id: 7, name: 'other', nickname: null }
    expect((await GET(req('GET', url), params({ id: 'batch-draft' }))).status).toBe(404)
    state.boundUser = null
    expect((await GET(req('GET', url), params({ id: 'batch-draft' }))).status).toBe(404)
  })

  it('GET /api/bot/batches/{id}/preview: owner draft preview has preview.summary', async () => {
    const { GET } = await import('./bot/batches/[id]/preview/route')
    db.fn('batch.findUnique').mockResolvedValue({ ...draftBatchRow({ pullRequests: [] }), itemReviewStarted: false })
    const { status, body } = await json(GET(req('GET', '/api/bot/batches/batch-draft/preview?platform=qq&platformId=10001'), params({ id: 'batch-draft' })))
    expect(status).toBe(200)
    expect(body.preview.summary).toBeTypeOf('object')
  })

  it('GET /api/bot/batches/recall: batchId + contentVersion of the latest submitted bot batch', async () => {
    const { GET } = await import('./bot/batches/recall/route')
    db.fn('batch.findFirst').mockResolvedValue({
      id: 'batch-sub', status: 'Submitted', contentVersion: 6, itemReviewStarted: false, reviewerId: null, reviewedAt: null,
      syncTaskId: null, _count: { pullRequests: 1 },
    })
    const { status, body } = await json(GET(req('GET', '/api/bot/batches/recall?platform=qq&platformId=10001')))
    expect(status).toBe(200)
    expect(body).toMatchObject({ batchId: 'batch-sub', contentVersion: int })
  })
})

function submittedBatchDetail() {
  return {
    id: 'batch-sub', description: '键道助手草稿批次', status: 'Submitted', creatorId: OWNER.id, contentVersion: 6,
    itemReviewStarted: false, syncTask: null, createAt: new Date(), updateAt: new Date(),
    creator: { id: OWNER.id, name: OWNER.name, nickname: null }, sourceIssue: null,
    pullRequests: [{
      id: 21, action: 'Create', word: '键道', oldWord: null, code: 'jdao', type: 'Phrase', weight: null, remark: null,
      status: 'Pending', appliedAt: null, userId: OWNER.id, batchId: 'batch-sub', createAt: new Date(), phrase: null,
      reviewNotes: [], dependencies: [], dependedBy: [], conflicts: [],
    }],
  }
}

describe('public batch reads used for submitted-word lookups (no session)', () => {
  it('GET /api/batches?status=Submitted&search=: batches[]{id,status,creator.id} + pagination', async () => {
    const { GET } = await import('./batches/route')
    db.fn('batch.findMany').mockResolvedValue([{
      id: 'batch-sub', status: 'Submitted', description: '', createAt: new Date(), creatorId: OWNER.id, syncTask: null,
      creator: { id: OWNER.id, name: OWNER.name, nickname: null }, pullRequests: [], _count: { pullRequests: 1 },
    }])
    db.fn('batch.count').mockResolvedValue(1)
    const { status, body } = await json(GET(req('GET', `/api/batches?status=Submitted&search=${encodeURIComponent('键道')}&page=1&pageSize=100`)))
    expect(status).toBe(200)
    expect(body).toMatchObject({
      batches: [{ id: 'batch-sub', status: 'Submitted', creator: { id: int } }],
      pagination: { page: int, total: int, totalPages: int },
    })
  })

  it('GET /api/batches/{id}: a Submitted batch is readable without a session', async () => {
    const { GET } = await import('./batches/[id]/route')
    db.fn('batch.findUnique').mockResolvedValue(submittedBatchDetail())
    const { status, body } = await json(GET(req('GET', '/api/batches/batch-sub'), params({ id: 'batch-sub' })))
    expect(status).toBe(200)
    expect(body.batch).toMatchObject({
      id: 'batch-sub', creatorId: int, status: 'Submitted',
      pullRequests: [{ action: 'Create', word: '键道', oldWord: null, code: 'jdao', type: 'Phrase', status: 'Pending' }],
    })
  })
})

// Write paths: conflict/warning scanners and the approval transaction are
// covered by their own suites; here they are neutral so only the route
// projection the bot reads is under test. The AI reviewer is never reached.
vi.mock('@/lib/services/batchConflictService', () => ({
  checkBatchConflictsWithWeight: vi.fn(async (items: Array<{ id: string }>) =>
    items.map(item => ({ id: item.id, conflict: { hasConflict: false } }))),
}))
vi.mock('@/lib/services/batchSubmitWarnings', () => ({ buildBatchSubmitWarnings: () => [] }))
vi.mock('@/lib/services/batchSkippedCodeWarnings', () => ({
  buildSkippedCandidateSlotWarnings: async () => [],
  collectSkippedCandidateSlotDependencies: async () => [],
}))
vi.mock('@/lib/services/batchPriorityOrderWarnings', () => ({ buildPriorityOrderWarnings: async () => [] }))
vi.mock('@/lib/services/batchApprovalService', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/services/batchApprovalService')>(),
  approveSubmittedBatch: vi.fn(async ({ batchId }: { batchId: string }) => ({ batch: { id: batchId, status: 'Approved' } })),
}))
vi.mock('@/lib/services/adminBatchReviewDetailService', () => ({
  getBatchReviewDetailSnapshot: vi.fn(),
  requestBatchMiaomiaoItemReview: vi.fn(),
}))
vi.mock('@/lib/services/batchBotReviewService', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/services/batchBotReviewService')>(),
  writeMiaomiaoItemReviewsByDigest: vi.fn(async () => ({ reviewed: [31], skipped: [] })),
}))

const identity = { platform: 'qq', platformId: '10001' }

function submitDraft() {
  return {
    id: 'batch-draft', creatorId: OWNER.id, status: 'Draft', contentVersion: 7, description: '键道助手草稿批次',
    pullRequests: [{
      id: 1, action: 'Create', status: 'Pending', word: '键道', oldWord: null, code: 'jdao', type: 'Phrase',
      weight: null, remark: null, needsManualReview: false, appliedAt: null, userId: OWNER.id,
    }],
  }
}

describe('draft writes and transitions (X-Bot-Token + bound platform user)', () => {
  it('POST /api/bot/batches/{id}/submit: 400 requiresConfirmation ticket, then 200 batch{id,status,contentVersion}', async () => {
    const { POST } = await import('./bot/batches/[id]/submit/route')
    const path = '/api/bot/batches/batch-draft/submit'
    db.fn('batch.findUnique').mockResolvedValue(submitDraft())
    db.fn('pullRequest.findMany').mockResolvedValue(submitDraft().pullRequests)
    const preview = await json(POST(req('POST', path, { ...identity, expectedContentVersion: 7 }), params({ id: 'batch-draft' })))
    expect(preview.status).toBe(400)
    expect(preview.body).toMatchObject({
      success: false, requiresConfirmation: true, batchId: 'batch-draft', contentVersion: 7,
      warningDigest: hex64, snapshotDigest: hex64, warnings: expect.any(Array),
    })

    db.fn('batch.updateMany').mockResolvedValue({ count: 1 })
    const submitted = await json(POST(req('POST', path, {
      ...identity, expectedContentVersion: 7, confirmed: true,
      expectedWarningDigest: preview.body.warningDigest, expectedSnapshotDigest: preview.body.snapshotDigest,
    }), params({ id: 'batch-draft' })))
    expect(submitted.status).toBe(200)
    expect(submitted.body).toMatchObject({
      success: true, approvedItemIds: expect.any(Array),
      batch: { id: 'batch-draft', status: 'Submitted', contentVersion: 8 },
    })
  })

  it('POST /api/bot/batches/{id}/submit: 404 missing batch or unbound user, 403 foreign batch', async () => {
    const { POST } = await import('./bot/batches/[id]/submit/route')
    const call = () => POST(req('POST', '/api/bot/batches/batch-draft/submit', { ...identity, expectedContentVersion: 7 }), params({ id: 'batch-draft' }))
    expect((await call()).status).toBe(404)
    db.fn('batch.findUnique').mockResolvedValue({ ...submitDraft(), creatorId: 7 })
    expect((await call()).status).toBe(403)
    state.boundUser = null
    expect((await call()).status).toBe(404)
  })

  it('POST /api/bot/batches/{id}/auto-approve: success + batch{id, status:"Approved"}; stale version 409', async () => {
    const { POST } = await import('./bot/batches/[id]/auto-approve/route')
    const submitted = { ...submitDraft(), status: 'Submitted', contentVersion: 8 }
    db.fn('batch.findUnique').mockResolvedValue(submitted)
    const call = (expectedContentVersion: number) => POST(req('POST', '/api/bot/batches/batch-draft/auto-approve', {
      ...identity, reviewNote: '本喵自动审词通过', expectedContentVersion,
    }), params({ id: 'batch-draft' }))
    const ok = await json(call(8))
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ success: true, batch: { id: 'batch-draft', status: 'Approved' } })
    const stale = await json(call(7))
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ success: false, message: expect.any(String) })
  })

  it('POST /api/bot/batches/{id}/community-approve: failures carry success:false + message; stale version 409', async () => {
    const { POST } = await import('./bot/batches/[id]/community-approve/route')
    db.fn('batch.findUnique').mockResolvedValue({ ...submitDraft(), status: 'Submitted', contentVersion: 8 })
    const call = () => POST(req('POST', '/api/bot/batches/batch-draft/community-approve', {
      ...identity, voters: [{ platform: 'qq', platformId: '20002' }], expectedContentVersion: 7,
    }), params({ id: 'batch-draft' }))
    const stale = await json(call())
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ success: false, message: expect.any(String) })
    state.boundUser = null
    expect((await call()).status).toBe(404)
  })

  it('POST /api/bot/batches/recall: success + batchId/contentVersion/status:"Draft"; changed batch is 409', async () => {
    const { POST } = await import('./bot/batches/recall/route')
    const submitted = {
      id: 'batch-sub', status: 'Submitted', contentVersion: 6, itemReviewStarted: false, reviewerId: null,
      reviewedAt: null, syncTaskId: null, _count: { pullRequests: 1 },
    }
    db.fn('batch.findFirst').mockResolvedValueOnce(submitted).mockResolvedValueOnce(null)
    db.fn('batch.updateMany').mockResolvedValueOnce({ count: 1 })
    const call = () => POST(req('POST', '/api/bot/batches/recall', { ...identity, batchId: 'batch-sub', expectedContentVersion: 6 }))
    const ok = await json(call())
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ success: true, batchId: 'batch-sub', contentVersion: 7, status: 'Draft' })

    db.fn('batch.findFirst').mockResolvedValueOnce(submitted).mockResolvedValueOnce(null)
    const stale = await json(call())
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ success: false, message: expect.any(String) })
  })

  it('POST /api/bot/pull-requests/batch-draft: unconfirmed write is a 400 ticket {requiresConfirmation, batchId, contentVersion, warningDigest}', async () => {
    const { POST } = await import('./bot/pull-requests/batch-draft/route')
    const { status, body } = await json(POST(req('POST', '/api/bot/pull-requests/batch-draft', {
      ...identity, items: [{ action: 'Create', word: '键道', code: 'jdao', type: 'Phrase' }],
    })))
    expect(status).toBe(400)
    expect(body).toMatchObject({
      success: false, requiresConfirmation: true, batchId: expect.any(String), contentVersion: 0, warningDigest: hex64,
    })
  })

  it('DELETE /api/bot/pull-requests/batch-draft: success counts + contentVersion; changed draft is 409', async () => {
    const { DELETE } = await import('./bot/pull-requests/batch-draft/route')
    const target = { id: 11, word: '键道', code: 'jdao', action: 'Create', type: 'Phrase' }
    const call = () => DELETE(req('DELETE', '/api/bot/pull-requests/batch-draft', {
      ...identity, batchId: 'batch-draft', ids: [11], expectedContentVersion: 4, expectedTargets: [target],
    }))
    db.fn('batch.updateMany').mockResolvedValueOnce({ count: 1 })
    db.fn('pullRequest.findMany').mockResolvedValueOnce([target])
    db.fn('pullRequest.deleteMany').mockResolvedValueOnce({ count: 1 })
    db.fn('batch.findUniqueOrThrow').mockResolvedValueOnce({ contentVersion: 5, pullRequests: [] })
    const ok = await json(call())
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({
      success: true, batchId: 'batch-draft', contentVersion: 5, successCount: 1, deleted: [{ id: 11 }],
      failed: [], draftItems: [],
    })

    const stale = await json(call())
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ success: false, message: expect.any(String) })
  })

  it('POST /api/bot/pull-requests/batch: previewOnly answers HTTP 200 with the ticket the undo restore checks', async () => {
    const { POST } = await import('./bot/pull-requests/batch/route')
    db.fn('batch.findUnique').mockResolvedValue({ id: 'batch-draft', creatorId: OWNER.id, status: 'Draft', contentVersion: 4 })
    const body = { ...identity, batchId: 'batch-draft', items: [{ action: 'Create', word: '键道', code: 'jdao', type: 'Phrase' }] }
    const preview = await json(POST(req('POST', '/api/bot/pull-requests/batch', { ...body, confirmed: false, previewOnly: true })))
    expect(preview.status).toBe(200)
    expect(preview.body).toMatchObject({ requiresConfirmation: true, batchId: 'batch-draft', contentVersion: 4, warningDigest: hex64 })

    state.boundUser = null
    expect((await POST(req('POST', '/api/bot/pull-requests/batch', body))).status).toBe(404)
  })

  it('POST /api/bot/pull-requests/batch: confirmed ticket writes and returns success/batchId/pullRequestCount/contentVersion; stale digest is 409', async () => {
    const { POST } = await import('./bot/pull-requests/batch/route')
    const draft = { id: 'batch-draft', creatorId: OWNER.id, status: 'Draft', description: '键道助手草稿批次', contentVersion: 4 }
    db.fn('batch.findUnique').mockResolvedValue(draft)
    const items = [{ action: 'Create', word: '键道', code: 'jdao', type: 'Phrase' }]
    const body = { ...identity, batchId: 'batch-draft', items }
    const preview = await json(POST(req('POST', '/api/bot/pull-requests/batch', { ...body, confirmed: false, previewOnly: true })))

    db.fn('batch.updateMany').mockResolvedValueOnce({ count: 1 })
    db.fn('pullRequest.create').mockResolvedValueOnce({ id: 41, ...items[0], batchId: 'batch-draft' })
    const written = await json(POST(req('POST', '/api/bot/pull-requests/batch', {
      ...body, confirmed: true, expectedContentVersion: 4, expectedWarningDigest: preview.body.warningDigest,
    })))
    expect(written.status).toBe(200)
    expect(written.body).toMatchObject({ success: true, batchId: 'batch-draft', pullRequestCount: items.length, contentVersion: 5 })
    expect(db.fn('pullRequest.create')).toHaveBeenCalledTimes(1)

    // The version claim would succeed, so only the digest check may refuse.
    db.fn('batch.updateMany').mockResolvedValue({ count: 1 })
    db.fn('pullRequest.create').mockClear()
    const stale = await json(POST(req('POST', '/api/bot/pull-requests/batch', {
      ...body, confirmed: true, expectedContentVersion: 4, expectedWarningDigest: '0'.repeat(64),
    })))
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ success: false, message: expect.any(String) })
    expect(db.fn('pullRequest.create')).not.toHaveBeenCalled()
  })

  it('POST /api/bot/pull-requests/batch-draft: confirmed ticket writes and returns the full draft result; stale digest is 409', async () => {
    const { POST } = await import('./bot/pull-requests/batch-draft/route')
    const items = [{ action: 'Create', word: '键道', code: 'jdao', type: 'Phrase' }]
    const body = { ...identity, batchId: 'batch-draft', expectedContentVersion: 4, items }
    db.fn('batch.findUnique').mockResolvedValue({ id: 'batch-draft', creatorId: OWNER.id, status: 'Draft', contentVersion: 4 })
    const preview = await json(POST(req('POST', '/api/bot/pull-requests/batch-draft', body)))
    expect(preview.status).toBe(400)

    db.fn('batch.findUnique')
      .mockResolvedValueOnce({ id: 'batch-draft', creatorId: OWNER.id, status: 'Draft', contentVersion: 4 })
      .mockResolvedValueOnce({
        contentVersion: 5,
        pullRequests: [{ id: 41, action: 'Create', word: '键道', code: 'jdao', type: 'Phrase', weight: null, status: 'Pending', conflictReason: null, needsManualReview: false }],
      })
    db.fn('batch.updateMany').mockResolvedValueOnce({ count: 1 })
    const written = await json(POST(req('POST', '/api/bot/pull-requests/batch-draft', {
      ...body, confirmed: true, expectedWarningDigest: preview.body.warningDigest,
    })))
    expect(written.status).toBe(200)
    expect(written.body).toMatchObject({
      success: true, batchId: 'batch-draft', contentVersion: 5,
      successCount: 1, failedCount: 0, skippedCount: 0, warnedCount: 0, failed: [], skipped: [], warned: [],
      draftItems: [{ id: int, action: 'Create', word: '键道', code: 'jdao', type: 'Phrase', weight: null, status: 'Pending', needsManualReview: false }],
      draftTotal: 1,
    })
    expect(db.fn('pullRequest.create')).toHaveBeenCalledTimes(1)

    db.fn('batch.findUnique').mockResolvedValue({ id: 'batch-draft', creatorId: OWNER.id, status: 'Draft', contentVersion: 4 })
    // The version claim would succeed, so only the digest check may refuse.
    db.fn('batch.updateMany').mockResolvedValue({ count: 1 })
    db.fn('pullRequest.create').mockClear()
    const stale = await json(POST(req('POST', '/api/bot/pull-requests/batch-draft', {
      ...body, confirmed: true, expectedWarningDigest: '0'.repeat(64),
    })))
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ success: false, message: expect.any(String) })
    expect(db.fn('pullRequest.create')).not.toHaveBeenCalled()
  })

  it('PATCH /api/bot/pull-requests/{id}: weight update success; changed item/version is 409', async () => {
    const { PATCH } = await import('./bot/pull-requests/[id]/route')
    const expectedTarget = { id: 11, word: '键道', code: 'jdao', action: 'Create', type: 'Phrase', weight: null }
    const call = () => PATCH(req('PATCH', '/api/bot/pull-requests/11', {
      ...identity, batchId: 'batch-draft', expectedContentVersion: 4, expectedTarget, weight: 100_000,
    }), params({ id: '11' }))
    db.fn('batch.updateMany').mockResolvedValueOnce({ count: 1 })
    db.fn('pullRequest.findFirst').mockResolvedValueOnce({ ...expectedTarget, oldWord: null })
    db.fn('pullRequest.updateMany').mockResolvedValueOnce({ count: 1 })
    const ok = await json(call())
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ success: true })

    const stale = await json(call())
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ success: false, message: expect.any(String) })
  })

  it('DELETE /api/bot/pull-requests/{id}: success + batchId; changed target is 409', async () => {
    const { DELETE } = await import('./bot/pull-requests/[id]/route')
    const target = { id: 11, word: '键道', code: 'jdao', action: 'Create', type: 'Phrase' }
    const call = () => DELETE(req('DELETE', '/api/bot/pull-requests/11', {
      ...identity, batchId: 'batch-draft', expectedContentVersion: 4, expectedTargets: [target],
    }), params({ id: '11' }))
    db.fn('batch.updateMany').mockResolvedValueOnce({ count: 1 })
    db.fn('pullRequest.findMany').mockResolvedValueOnce([target])
    db.fn('pullRequest.deleteMany').mockResolvedValueOnce({ count: 1 })
    const ok = await json(call())
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ success: true, batchId: 'batch-draft' })

    const stale = await json(call())
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ success: false, message: expect.any(String) })
  })

  it('POST /api/bot/batches/{id}/auto-review: success + reviewed/skipped lists; rate limit is 429 {rateLimited:true}', async () => {
    const { POST } = await import('./bot/batches/[id]/auto-review/route')
    const review = await import('@/lib/services/adminBatchReviewDetailService')
    const row = { id: 31, action: 'Create', word: '键道', oldWord: null, code: 'jdao', type: 'Phrase', weight: null, remark: null, appliedAt: null }
    vi.mocked(review.getBatchReviewDetailSnapshot).mockResolvedValue({
      batch: { id: 'batch-draft', status: 'Draft', pullRequests: [row] }, rawPullRequests: [row],
    } as never)
    vi.mocked(review.requestBatchMiaomiaoItemReview).mockResolvedValueOnce({ items: [] } as never)
    const ok = await json(POST(req('POST', '/api/bot/batches/batch-draft/auto-review', { prIds: [31, 32] }), params({ id: 'batch-draft' })))
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ success: true, reviewed: [31], skipped: [32] })

    const { MiaomiaoReviewRateLimitError } = await import('@/lib/services/batchBotReviewService')
    vi.mocked(review.requestBatchMiaomiaoItemReview).mockRejectedValueOnce(new MiaomiaoReviewRateLimitError())
    const limited = await json(POST(req('POST', '/api/bot/batches/batch-draft/auto-review', { prIds: [31] }), params({ id: 'batch-draft' })))
    expect(limited.status).toBe(429)
    expect(limited.body).toMatchObject({ rateLimited: true })
  })
})

describe('GET /api/phrases/by-code (deletion fill rule: prefix count, no session)', () => {
  type Row = { id: number; word: string; code: string; type: string; status: string; weight: number; remark: null; user: null }
  // Evaluates the Prisma `where` the route sends, so the filter semantics (not
  // just the call shape) are under test. Unknown operators throw: fail closed.
  function matches(row: Row, where: Record<string, unknown>): boolean {
    return Object.entries(where).every(([key, condition]) => {
      const value = row[key as keyof Row]
      if (condition === null || typeof condition !== 'object') return value === condition
      return Object.entries(condition).every(([op, arg]) => {
        if (op === 'startsWith') return typeof value === 'string' && value.startsWith(arg as string)
        if (op === 'equals') return value === arg
        if (op === 'not') return value !== arg
        if (op === 'in') return (arg as unknown[]).includes(value)
        throw new Error(`unsupported filter ${key}.${op}`)
      })
    })
  }
  const types = Object.values(PhraseType)
  const rows: Row[] = [
    // One Finish row per dictionary type; the Single row sits exactly on the queried code.
    ...types.map((type, index) => ({ id: index + 1, word: `w${index}`, code: index === 0 ? 'jd' : `jd${'abcdefghijk'[index]}`, type, status: 'Finish', weight: index, remark: null, user: null })),
    { id: 90, word: 'draft', code: 'jdz', type: 'Phrase', status: 'Draft', weight: 0, remark: null, user: null },
    { id: 91, word: 'reject', code: 'jdy', type: 'Phrase', status: 'Reject', weight: 0, remark: null, user: null },
    { id: 92, word: 'other', code: 'jx', type: 'Phrase', status: 'Finish', weight: 0, remark: null, user: null },
    { id: 93, word: 'infix', code: 'xjd', type: 'Phrase', status: 'Finish', weight: 0, remark: null, user: null },
  ]

  beforeEach(() => {
    db.fn('phrase.findMany').mockImplementation(async ({ where, skip = 0, take = Infinity }: { where: Record<string, unknown>; skip?: number; take?: number }) =>
      rows.filter(row => matches(row, where)).sort((a, b) => a.weight - b.weight || a.id - b.id).slice(skip, skip + take))
    db.fn('phrase.count').mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
      rows.filter(row => matches(row, where)).length)
  })

  async function page(code: string, number: number) {
    const { GET } = await import('./phrases/by-code/route')
    return json(GET(req('GET', `/api/phrases/by-code?code=${code}&page=${number}`)))
  }

  it('counts every Finish phrase whose code starts with the prefix, across all types, including the exact code', async () => {
    const first = await page('jd', 1)
    expect(first.status).toBe(200)
    expect(first.body.phrases).toBeInstanceOf(Array)
    expect(first.body.pagination).toMatchObject({ total: int })
    // Actual behaviour: `startsWith` also matches the queried code itself.
    expect(first.body.pagination.total).toBe(types.length)

    const second = await page('jd', 2)
    const listed = [...first.body.phrases, ...second.body.phrases] as Array<{ code: string; type: string }>
    expect(listed.map(phrase => phrase.code).sort()).toEqual(rows.filter(row => row.id <= types.length).map(row => row.code).sort())
    expect(new Set(listed.map(phrase => phrase.type))).toEqual(new Set(types))
    expect(listed.map(phrase => phrase.code)).toContain('jd')
  })

  it('reports total 0 and no phrases when nothing matches', async () => {
    const { status, body } = await page('qq', 1)
    expect(status).toBe(200)
    expect(body.phrases).toEqual([])
    expect(body.pagination.total).toBe(0)
  })
})
