import { createHmac } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import {
  classifyAppAssets,
  compareSemver,
  fetchAppReleasesCatalog,
  parseFlutterTag,
  type AppPlatformId,
} from '@/lib/appReleases'
import { aiCalendar } from './aiEntitlement'
import { DAY_MS } from './aiQuota'
import { buildUsageFindings, formatMonthDayZh, type UsageFinding } from './usageFindings'

export const WORD_COMMITS_START_DATE = '2026-12-23'
export const OTHER_ROUTE_NAME = '其他'
export const APP_GITHUB_REPO = 'xkinput/keytao-app'
export const MAX_DAILY_VISITORS_PER_DAY = 50_000
export const ADMIN_USAGE_CACHE_TTL_MS = 55 * 1000
export const ADMIN_USAGE_CACHE_MAX_ENTRIES = 8
export const GITHUB_REFRESH_INTERVAL_MS = 60 * 60 * 1000
export const CDN_DOWNLOADS_REFRESH_INTERVAL_MS = 5 * 60 * 1000
const CDN_DOWNLOAD_COUNTS_URL = 'https://dl.keytao.rea.ink/stats/downloads'
// Days read again after a restart; later refreshes start at the last day that was read.
const CDN_DOWNLOADS_CATCH_UP_DAYS = 7
export const MONTH_KEY_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/
export type UsageRangeDays = 7 | 30 | 90
export type DownloadClientKind = 'app' | 'web'
export type ComparisonTarget = '上期' | '上月' | '上月同期'

export class InvalidUsageRangeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidUsageRangeError'
  }
}

const STATIC_KNOWN_ROUTES = new Set([
  '/',
  '/about',
  '/ai',
  '/auth/app-callback',
  '/billing',
  '/developer',
  '/install',
  '/issues',
  '/login',
  '/market',
  '/phrases',
  '/phrases/history',
  '/practice',
  '/privacy',
  '/profile',
  '/pull-requests',
  '/register',
  '/sponsor',
  '/sync',
  '/user-dictionary',
])

const DYNAMIC_ROUTE_PREFIXES: ReadonlyArray<{ prefix: string; collapsed: string }> = [
  { prefix: '/market/', collapsed: '/market/[id]' },
  { prefix: '/issues/', collapsed: '/issues/[id]' },
  { prefix: '/batch/', collapsed: '/batch/[id]' },
  { prefix: '/pull-requests/', collapsed: '/pull-requests/[id]' },
]

export const ROUTE_LABELS: Record<string, string> = {
  '/install': '安装 /install',
  '/': '首页 /',
  '/market': '市场 /market',
  '/market/[id]': '市场详情 /market/[id]',
  '/ai': 'AI /ai',
  '/phrases': '词库 /phrases',
  '/phrases/history': '词条历史 /phrases/history',
  '/practice': '练习 /practice',
  '/issues': '讨论 /issues',
  '/issues/[id]': '讨论详情 /issues/[id]',
  '/pull-requests': '提议 /pull-requests',
  '/pull-requests/[id]': '提议详情 /pull-requests/[id]',
  '/batch/[id]': '批次 /batch/[id]',
  '/user-dictionary': '个人词库 /user-dictionary',
  '/sync': '同步 /sync',
  '/developer': '开发者 /developer',
  '/billing': '账单 /billing',
  '/sponsor': '赞助 /sponsor',
  '/about': '关于 /about',
  '/privacy': '隐私 /privacy',
  '/profile': '个人中心 /profile',
  '/login': '登录 /login',
  '/register': '注册 /register',
  '/auth/app-callback': '应用回调 /auth/app-callback',
  [OTHER_ROUTE_NAME]: OTHER_ROUTE_NAME,
}

export const PLATFORM_LABELS: Record<AppPlatformId, string> = {
  linux: 'Linux',
  android: 'Android',
  windows: 'Windows',
  macos: 'macOS',
  ios: 'iOS',
}

const ALL_PLATFORMS: readonly AppPlatformId[] = ['linux', 'android', 'windows', 'macos', 'ios']

// Matches obvious crawlers, link-preview fetchers, headless drivers, and CLI HTTP libraries.
const BOT_UA_PATTERN =
  /(?:^|[^a-z])(bot|crawler|spider|scraper|slurp|bingpreview|mediapartners-google|googleother|facebookexternalhit|headlesschrome|phantomjs|puppeteer|playwright|selenium|webdriver|lighthouse|pagespeed|gtmetrix|pingdom|uptimerobot|statuscake|curl|wget|python-requests|python-urllib|httpx|aiohttp|go-http-client|java\/|okhttp|axios|node-fetch|undici|postmanruntime|insomnia|apache-httpclient|scrapy|anthropic-ai|keytao-cdn-sync)\b|(?<!cu)(?:bot|crawler|spider)(?:[/;\s),]|$)/i

const INSTALLER_KEY_PATTERN =
  /^releases\/app\/(v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)\/([A-Za-z0-9._-]+)$/

export function formatRouteLabel(route: string): string {
  return ROUTE_LABELS[route] ?? route
}

export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const base = Date.parse(`${dateKey}T00:00:00Z`)
  return new Date(base + deltaDays * DAY_MS).toISOString().slice(0, 10)
}

export function buildDateRange(startKey: string, endKey: string): string[] {
  const result: string[] = []
  let current = startKey
  while (current <= endKey) {
    result.push(current)
    current = shiftDateKey(current, 1)
  }
  return result
}

export function formatAxisDate(dateKey: string): string {
  const [, m, d] = dateKey.split('-')
  return `${Number(m)}/${Number(d)}`
}

export function isValidMonthKey(raw: string): boolean {
  return MONTH_KEY_PATTERN.test(raw)
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

export function monthLastDateKey(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number)
  return `${monthKey}-${String(daysInMonth(y, m)).padStart(2, '0')}`
}

export function shiftMonthKey(monthKey: string, deltaMonths: number): string {
  const [y, m] = monthKey.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + deltaMonths, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

export function buildMonthRange(startMonth: string, endMonth: string): string[] {
  const result: string[] = []
  let current = startMonth
  while (current <= endMonth) {
    result.push(current)
    current = shiftMonthKey(current, 1)
  }
  return result
}

export interface UsagePeriod {
  kind: 'days' | 'month'
  days: UsageRangeDays | null
  month: string | null
  isRunning: boolean
  startKey: string
  endKey: string
  prevStartKey: string
  prevEndKey: string
  label: string
  prevLabel: string
  comparisonTarget: ComparisonTarget
}

export function buildUsagePeriod(
  selection: { days: UsageRangeDays } | { month: string },
  todayKey: string,
): UsagePeriod {
  if ('days' in selection) {
    const { days } = selection
    return {
      kind: 'days',
      days,
      month: null,
      isRunning: true,
      startKey: shiftDateKey(todayKey, -(days - 1)),
      endKey: todayKey,
      prevStartKey: shiftDateKey(todayKey, -(2 * days - 1)),
      prevEndKey: shiftDateKey(todayKey, -days),
      label: `这 ${days} 天`,
      prevLabel: `前 ${days} 天`,
      comparisonTarget: '上期',
    }
  }

  const { month } = selection
  const currentMonthKey = todayKey.slice(0, 7)
  const isRunning = month === currentMonthKey
  const startKey = `${month}-01`
  const endKey = isRunning ? todayKey : monthLastDateKey(month)
  const prevMonth = shiftMonthKey(month, -1)
  const prevStartKey = `${prevMonth}-01`
  let prevEndKey: string
  let prevLabel: string
  let comparisonTarget: ComparisonTarget

  if (isRunning) {
    const todayDay = Number(todayKey.slice(8, 10))
    const [py, pm] = prevMonth.split('-').map(Number)
    const cappedDay = Math.min(todayDay, daysInMonth(py, pm))
    prevEndKey = `${prevMonth}-${String(cappedDay).padStart(2, '0')}`
    prevLabel = '上月同期'
    comparisonTarget = '上月同期'
  } else {
    prevEndKey = monthLastDateKey(prevMonth)
    prevLabel = '上月'
    comparisonTarget = '上月'
  }

  const monthNum = Number(month.slice(5, 7))
  return {
    kind: 'month',
    days: null,
    month,
    isRunning,
    startKey,
    endKey,
    prevStartKey,
    prevEndKey,
    label: `${monthNum} 月`,
    prevLabel,
    comparisonTarget,
  }
}

export function formatReleaseDateZh(publishedAt: string): string {
  if (!publishedAt) return '—'
  const parsed = new Date(publishedAt)
  if (Number.isNaN(parsed.getTime())) return '—'
  const dateKey = aiCalendar(parsed).dateKey
  const [, m, d] = dateKey.split('-')
  return `${Number(m)}月${Number(d)}日`
}

/**
 * Normalizes a reported page path to a known route or '其他'.
 * Returns null for invalid paths or any /admin route (which must never be counted).
 */
export function normalizeTrackedPath(rawPath: unknown): string | null {
  if (typeof rawPath !== 'string') return null
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed.length > 256 || !trimmed.startsWith('/')) return null
  if (/[\u0000-\u001f\u007f\\]/.test(trimmed)) return null

  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? ''
  if (!withoutQuery.startsWith('/')) return null

  const collapsedSlashes = withoutQuery.replace(/\/{2,}/g, '/')
  const clean = collapsedSlashes.length > 1 && collapsedSlashes.endsWith('/')
    ? collapsedSlashes.slice(0, -1)
    : collapsedSlashes

  const segments = clean.split('/').slice(1)
  if (segments.some(seg => seg === '.' || seg === '..')) return null

  if (clean === '/admin' || clean.startsWith('/admin/')) return null
  if (STATIC_KNOWN_ROUTES.has(clean)) return clean

  for (const { prefix, collapsed } of DYNAMIC_ROUTE_PREFIXES) {
    if (clean.startsWith(prefix)) {
      const rest = clean.slice(prefix.length)
      if (rest.length > 0 && !rest.includes('/')) {
        return collapsed
      }
    }
  }

  return OTHER_ROUTE_NAME
}

export function isBotUserAgent(userAgent: string | null | undefined): boolean {
  if (!userAgent) return true
  const trimmed = userAgent.trim()
  if (!trimmed || trimmed.length < 8) return true
  return BOT_UA_PATTERN.test(trimmed)
}

export function isSameOriginRequest(request: Request): boolean {
  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase()
  if (secFetchSite && secFetchSite !== 'same-origin') {
    return false
  }

  let reqUrl: URL
  try {
    reqUrl = new URL(request.url)
  } catch {
    return false
  }

  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim().toLowerCase()
  const hostHeader = request.headers.get('host')?.trim().toLowerCase()
  const expectedHost = forwardedHost || hostHeader || reqUrl.host.toLowerCase()
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
  const expectedProto = forwardedProto ? `${forwardedProto}:` : reqUrl.protocol.toLowerCase()
  const expectedOrigin = `${expectedProto}//${expectedHost}`

  const origin = request.headers.get('origin')?.trim()
  if (origin) {
    try {
      const parsed = new URL(origin)
      return parsed.origin.toLowerCase() === expectedOrigin
    } catch {
      return false
    }
  }

  const referer = request.headers.get('referer')?.trim()
  if (referer) {
    try {
      const parsed = new URL(referer)
      return parsed.origin.toLowerCase() === expectedOrigin
    } catch {
      return false
    }
  }

  return false
}

function resolveVisitorSecret(): string {
  const secret = process.env.JWT_SECRET?.trim()
  if (process.env.NODE_ENV === 'production' && !secret) {
    throw new Error('JWT_SECRET is required in production')
  }
  return secret || 'keytao-dev-visitor-secret'
}

/**
 * Derives a daily-rotating privacy-preserving visitor hash.
 * The IP address is never stored or logged; the HMAC key rotates per dateKey.
 */
export function deriveVisitorHash(
  ip: string,
  userAgent: string,
  dateKey: string,
  secret?: string,
): string {
  const baseSecret = secret ?? resolveVisitorSecret()
  const dailyKey = createHmac('sha256', baseSecret)
    .update(`keytao:daily-visitor:v1:${dateKey}`)
    .digest()
  return createHmac('sha256', dailyKey)
    .update(`${ip}\0${userAgent}`)
    .digest('hex')
}

export interface ParsedInstallerKey {
  tag: string
  version: string
  filename: string
  platform: AppPlatformId
}

/**
 * Validates a CDN object key under releases/app/v<version>/<installer>
 * and resolves its platform via lib/appReleases.ts classifyAppAssets.
 */
export function parseInstallerKey(rawKey: unknown): ParsedInstallerKey | null {
  if (typeof rawKey !== 'string') return null
  const key = rawKey.trim()
  if (!key || key.length > 256) return null
  const match = INSTALLER_KEY_PATTERN.exec(key)
  if (!match) return null
  const [, tag, filename] = match
  const parsedTag = parseFlutterTag(tag)
  if (!parsedTag) return null

  const classified = classifyAppAssets(parsedTag.version, [
    {
      name: filename,
      size: 1,
      sha256: null,
      url: '',
      fallbackUrl: '',
      source: 'cdn',
    },
  ])

  for (const platform of ALL_PLATFORMS) {
    if (classified[platform].length > 0) {
      return {
        tag,
        version: parsedTag.version,
        filename,
        platform,
      }
    }
  }
  return null
}

interface CachedAdminUsage {
  todayDateKey: string
  computedAtMs: number
  expiresAtMs: number
  value: AdminUsageResponse
}

let runtimeStateEpoch = 0
let lastRolledDateKey: string | null = null
let inflightRollover: Promise<void> | null = null
let inflightGithubSync: Promise<boolean> | null = null
let lastGithubSuccessAtMs: number | null = null
let lastGithubSuccessDateKey: string | null = null
let lastGithubFailureAtMs: number | null = null
let inflightCdnSync: Promise<boolean> | null = null
let lastCdnAttemptAtMs: number | null = null
let lastCdnSuccessDateKey: string | null = null
const dailyVisitorCountByDay = new Map<string, number>()
const inflightVisitorCountByDay = new Map<string, Promise<number>>()
const adminUsageCache = new Map<string, CachedAdminUsage>()
const inflightAdminUsage = new Map<string, Promise<AdminUsageResponse>>()

export function resetUsageStatsRuntimeState() {
  runtimeStateEpoch += 1
  lastRolledDateKey = null
  inflightRollover = null
  inflightGithubSync = null
  lastGithubSuccessAtMs = null
  lastGithubSuccessDateKey = null
  lastGithubFailureAtMs = null
  inflightCdnSync = null
  lastCdnAttemptAtMs = null
  lastCdnSuccessDateKey = null
  dailyVisitorCountByDay.clear()
  inflightVisitorCountByDay.clear()
  adminUsageCache.clear()
  inflightAdminUsage.clear()
}

export function getAdminUsageCacheSizeForTests(): number {
  return adminUsageCache.size
}

/**
 * Atomically converts all DailyVisitor rows from days strictly before todayDateKey
 * into DailyMetric(kind='visitors') counts and deletes those rows in one transaction.
 * Safe when called repeatedly or concurrently in parallel: never double-counts.
 */
export async function finalizePastVisitors(todayDateKey: string): Promise<number> {
  const total = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('keytao_daily_visitors_rollover'))`
    const rows = await tx.$queryRaw<{ total: number }[]>`
      WITH deleted AS (
        DELETE FROM "daily_visitors"
        WHERE "dateKey" < ${todayDateKey}
        RETURNING "dateKey"
      ),
      counts AS (
        SELECT "dateKey", COUNT(*)::int AS cnt
        FROM deleted
        GROUP BY "dateKey"
      ),
      upserted AS (
        INSERT INTO "daily_metrics" ("dateKey", "kind", "name", "count")
        SELECT "dateKey", 'visitors', 'unique', cnt
        FROM counts
        ON CONFLICT ("dateKey", "kind", "name")
        DO UPDATE SET "count" = "daily_metrics"."count" + EXCLUDED."count"
        RETURNING "count"
      )
      SELECT COALESCE(SUM(cnt), 0)::int AS total FROM counts
    `
    return rows[0]?.total ?? 0
  })

  if (!lastRolledDateKey || todayDateKey > lastRolledDateKey) {
    lastRolledDateKey = todayDateKey
  }
  for (const key of dailyVisitorCountByDay.keys()) {
    if (key < todayDateKey) dailyVisitorCountByDay.delete(key)
  }
  return total
}

async function ensureVisitorRolloverForDay(todayDateKey: string): Promise<void> {
  if (lastRolledDateKey !== null && todayDateKey <= lastRolledDateKey) return
  if (inflightRollover) {
    await inflightRollover
    if (lastRolledDateKey !== null && todayDateKey <= lastRolledDateKey) return
  }
  inflightRollover = finalizePastVisitors(todayDateKey)
    .then(() => undefined)
    .finally(() => {
      inflightRollover = null
    })
  await inflightRollover
}

async function getDailyVisitorCount(dateKey: string): Promise<number> {
  const cached = dailyVisitorCountByDay.get(dateKey)
  if (cached !== undefined) return cached
  const inflight = inflightVisitorCountByDay.get(dateKey)
  if (inflight) return inflight

  const promise = prisma.dailyVisitor
    .count({ where: { dateKey } })
    .then(count => {
      dailyVisitorCountByDay.set(dateKey, count)
      while (dailyVisitorCountByDay.size > 4) {
        const oldest = dailyVisitorCountByDay.keys().next().value
        if (oldest === undefined) break
        dailyVisitorCountByDay.delete(oldest)
      }
      return count
    })
    .finally(() => {
      inflightVisitorCountByDay.delete(dateKey)
    })

  inflightVisitorCountByDay.set(dateKey, promise)
  return promise
}

async function maybeRecordDailyVisitor(
  dateKey: string,
  hash: string,
  maxDailyVisitors: number,
): Promise<void> {
  if (lastRolledDateKey !== null && dateKey < lastRolledDateKey) return

  const currentCount = await getDailyVisitorCount(dateKey)
  if (currentCount >= maxDailyVisitors) return

  // Re-check after awaiting count in case a midnight rollover finished concurrently.
  if (lastRolledDateKey !== null && dateKey < lastRolledDateKey) return

  const inserted = await prisma.$executeRaw`
    INSERT INTO "daily_visitors" ("dateKey", "hash")
    SELECT ${dateKey}, ${hash}
    WHERE NOT EXISTS (
      SELECT 1 FROM "daily_metrics"
      WHERE "dateKey" = ${dateKey}
        AND "kind" = 'visitors'
        AND "name" = 'unique'
    )
    ON CONFLICT ("dateKey", "hash") DO NOTHING
  `
  if (inserted > 0) {
    const prev = dailyVisitorCountByDay.get(dateKey) ?? currentCount
    dailyVisitorCountByDay.set(dateKey, prev + Number(inserted))
  }
}

export async function recordPageView(params: {
  route: string
  ip: string
  userAgent: string
  now?: Date
  triggerGithubSync?: boolean
  maxDailyVisitors?: number
}): Promise<void> {
  const now = params.now ?? new Date()
  const { dateKey } = aiCalendar(now)
  const hash = deriveVisitorHash(params.ip, params.userAgent, dateKey)
  const maxDailyVisitors = params.maxDailyVisitors ?? MAX_DAILY_VISITORS_PER_DAY

  await ensureVisitorRolloverForDay(dateKey)

  await Promise.all([
    prisma.dailyMetric.upsert({
      where: { dateKey_kind_name: { dateKey, kind: 'page', name: params.route } },
      create: { dateKey, kind: 'page', name: params.route, count: 1 },
      update: { count: { increment: 1 } },
    }),
    maybeRecordDailyVisitor(dateKey, hash, maxDailyVisitors),
  ])

  const allowGithubSync =
    params.triggerGithubSync ?? (!process.env.VITEST && process.env.NODE_ENV !== 'test')
  if (allowGithubSync) {
    void syncCdnDownloads({ now })
    if (isGithubSyncDue(now)) void syncGithubReleaseDownloads({ now }).catch(() => undefined)
  }
}

/** Sums one day's answer of the CDN Worker per version|platform|client. Null when the answer is unusable. */
function parseCdnDownloadCounts(raw: unknown): Map<string, number> | null {
  const downloads = (raw as { downloads?: unknown } | null)?.downloads
  if (!Array.isArray(downloads)) return null
  const byName = new Map<string, number>()
  for (const entry of downloads as Array<Record<string, unknown> | null>) {
    const parsed = parseInstallerKey(entry?.key)
    const client = entry?.client
    const count = entry?.count
    if (!parsed || (client !== 'app' && client !== 'web')) continue
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0) continue
    const name = `${parsed.version}|${parsed.platform}|${client}`
    byName.set(name, (byName.get(name) ?? 0) + count)
  }
  return byName
}

/**
 * Reads the CDN download counts of every day since the last read and stores them as absolute numbers,
 * so reading a day again never counts a download twice. Runs at most once per five minutes.
 */
export async function syncCdnDownloads(options?: {
  now?: Date
  fetchImpl?: typeof fetch
}): Promise<boolean> {
  if (inflightCdnSync) return inflightCdnSync
  const secret = process.env.STATS_INGEST_SECRET?.trim()
  if (!secret) return false

  const now = options?.now ?? new Date()
  const nowMs = now.getTime()
  if (
    lastCdnAttemptAtMs !== null
    && nowMs >= lastCdnAttemptAtMs
    && nowMs - lastCdnAttemptAtMs < CDN_DOWNLOADS_REFRESH_INTERVAL_MS
  ) {
    return false
  }
  lastCdnAttemptAtMs = nowMs

  const epoch = runtimeStateEpoch
  const fetchImpl = options?.fetchImpl ?? fetch
  const { dateKey: todayKey } = aiCalendar(now)
  const firstKey = lastCdnSuccessDateKey ?? shiftDateKey(todayKey, -(CDN_DOWNLOADS_CATCH_UP_DAYS - 1))

  const syncPromise = Promise.all(
    buildDateRange(firstKey, todayKey).map(async dateKey => {
      const res = await fetchImpl(`${CDN_DOWNLOAD_COUNTS_URL}?day=${dateKey}`, {
        headers: { 'X-Stats-Ingest-Secret': secret },
        cache: 'no-store',
        signal: AbortSignal.timeout(6000),
      })
      const counts = res.ok ? parseCdnDownloadCounts(await res.json()) : null
      if (!counts) throw new Error(`CDN download counts unavailable: ${res.status}`)
      return Array.from(counts, ([name, count]) => ({ dateKey, name, count }))
    }),
  )
    .then(async days => {
      await prisma.$transaction(
        days.flat().map(({ dateKey, name, count }) =>
          prisma.dailyMetric.upsert({
            where: { dateKey_kind_name: { dateKey, kind: 'download', name } },
            create: { dateKey, kind: 'download', name, count },
            update: { count },
          }),
        ),
      )
      if (epoch === runtimeStateEpoch) lastCdnSuccessDateKey = todayKey
      return true
    })
    .catch(error => {
      console.error('[usage-stats] CDN downloads not read:', error instanceof Error ? error.message : String(error))
      return false
    })
    .finally(() => {
      if (inflightCdnSync === syncPromise) inflightCdnSync = null
    })

  inflightCdnSync = syncPromise
  return syncPromise
}

export interface GithubPlatformCount {
  version: string
  platform: AppPlatformId
  count: number
}

const MIN_INSTALLERS_FOR_OWN_DOWNLOADS = 8

export function extractGithubDownloadCounts(releasesJson: unknown): GithubPlatformCount[] | null {
  if (!Array.isArray(releasesJson)) return null
  const byKey = new Map<string, GithubPlatformCount>()

  for (const item of releasesJson) {
    if (!item || typeof item !== 'object') continue
    const rel = item as Record<string, unknown>
    if (rel.draft === true) continue
    const tag = typeof rel.tag_name === 'string' ? rel.tag_name : ''
    const parsed = parseFlutterTag(tag)
    if (!parsed) continue

    const countByAsset = new Map<string, number>()
    const rawAssets = Array.isArray(rel.assets)
      ? rel.assets
          .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
          .flatMap(a => {
            const name = typeof a.name === 'string' ? a.name : ''
            if (!name) return []
            const dl = typeof a.download_count === 'number' && Number.isFinite(a.download_count) && a.download_count >= 0
              ? Math.floor(a.download_count)
              : 0
            countByAsset.set(name, (countByAsset.get(name) ?? 0) + dl)
            return [{
              name,
              size: typeof a.size === 'number' && a.size > 0 ? a.size : 0,
              sha256: null,
              url: '',
              fallbackUrl: '',
              source: 'github' as const,
            }]
          })
      : []

    const classified = classifyAppAssets(parsed.version, rawAssets)
    // Our CDN copy and release checks fetch every installer of a release, so the least
    // downloaded one shows how often. A release with few installers gives no such estimate.
    const installerCounts = ALL_PLATFORMS.flatMap(platform =>
      classified[platform].map(v => countByAsset.get(v.assetName) ?? 0),
    )
    const ownDownloads = installerCounts.length >= MIN_INSTALLERS_FOR_OWN_DOWNLOADS
      ? Math.min(...installerCounts)
      : 0
    for (const platform of ALL_PLATFORMS) {
      const variants = classified[platform]
      if (variants.length === 0) continue
      const sum = variants.reduce((acc, v) => acc + (countByAsset.get(v.assetName) ?? 0) - ownDownloads, 0)
      const composite = `${parsed.version}|${platform}`
      const prev = byKey.get(composite)
      byKey.set(composite, {
        version: parsed.version,
        platform,
        count: (prev?.count ?? 0) + sum,
      })
    }
  }

  return Array.from(byKey.values())
}

const GITHUB_FAILURE_COOLDOWN_MS = 5 * 60 * 1000

/**
 * Pure in-memory check for whether a GitHub download snapshot fetch is due.
 * Never performs a database read so recordPageView can call it on every view.
 */
function isGithubSyncDue(now: Date, bypassCooldown = false): boolean {
  if (inflightGithubSync) return false
  const nowMs = now.getTime()
  const { dateKey } = aiCalendar(now)

  if (
    lastGithubSuccessAtMs !== null
    && lastGithubSuccessDateKey === dateKey
    && nowMs >= lastGithubSuccessAtMs
    && nowMs - lastGithubSuccessAtMs < GITHUB_REFRESH_INTERVAL_MS
  ) {
    return false
  }

  if (
    !bypassCooldown
    && lastGithubFailureAtMs !== null
    && nowMs >= lastGithubFailureAtMs
    && nowMs - lastGithubFailureAtMs < GITHUB_FAILURE_COOLDOWN_MS
  ) {
    return false
  }

  return true
}

/**
 * Fetches cumulative download_count per version & platform from GitHub Releases API
 * and upserts today's Asia/Shanghai snapshot at most once per hour in this process.
 * On failure, existing stored snapshots are left untouched.
 */
export async function syncGithubReleaseDownloads(options?: {
  now?: Date
  fetchImpl?: typeof fetch
  bypassCooldown?: boolean
}): Promise<boolean> {
  if (inflightGithubSync) return inflightGithubSync

  const now = options?.now ?? new Date()
  const nowMs = now.getTime()
  const { dateKey } = aiCalendar(now)
  const fetchImpl = options?.fetchImpl ?? fetch

  if (!isGithubSyncDue(now, Boolean(options?.bypassCooldown))) {
    return false
  }

  const epoch = runtimeStateEpoch
  const syncPromise = (async (): Promise<boolean> => {
    const allReleases: unknown[] = []
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'KeyTao-Next',
    }
    const token = process.env.GITHUB_TOKEN?.trim()
    if (token) {
      headers.Authorization = `Bearer ${token}`
    }

    try {
      for (let page = 1; page <= 5; page++) {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 6000)
        try {
          const res = await fetchImpl(
            `https://api.github.com/repos/${APP_GITHUB_REPO}/releases?per_page=100&page=${page}`,
            { headers, cache: 'no-store', signal: controller.signal },
          )
          if (!res.ok) {
            if (epoch === runtimeStateEpoch) lastGithubFailureAtMs = nowMs
            return false
          }
          const pageData = await res.json()
          if (!Array.isArray(pageData)) {
            if (epoch === runtimeStateEpoch) lastGithubFailureAtMs = nowMs
            return false
          }
          allReleases.push(...pageData)
          if (pageData.length < 100) break
        } finally {
          clearTimeout(timer)
        }
      }
    } catch {
      if (epoch === runtimeStateEpoch) lastGithubFailureAtMs = nowMs
      return false
    }

    const entries = extractGithubDownloadCounts(allReleases)
    if (!entries || entries.length === 0) {
      return false
    }

    await prisma.$transaction(
      entries.map(entry => {
        const name = `${entry.version}|${entry.platform}`
        return prisma.dailyMetric.upsert({
          where: { dateKey_kind_name: { dateKey, kind: 'github', name } },
          create: { dateKey, kind: 'github', name, count: entry.count },
          update: { count: entry.count },
        })
      }),
    )
    if (epoch === runtimeStateEpoch) {
      lastGithubSuccessAtMs = nowMs
      lastGithubSuccessDateKey = dateKey
    }
    return true
  })()

  inflightGithubSync = syncPromise
  syncPromise.finally(() => {
    if (inflightGithubSync === syncPromise) {
      inflightGithubSync = null
    }
  })

  return syncPromise
}

export interface MonthlyUsageDatum {
  month: string
  label: string
  fullLabel: string
  activeUsers: number | null
  wordCommits: number | null
  downloads: number | null
  pageViews: number | null
}

export interface AdminUsageResponse {
  days: UsageRangeDays | null
  month: string | null
  generatedAt: string
  todayDateKey: string
  rangeStartKey: string
  rangeEndKey: string
  comparisonTarget: ComparisonTarget
  availableMonths: {
    first: string
    last: string
  }
  kpis: {
    activeUsers: number
    totalUsers: number
    activeUserSharePct: number
    prevActiveUsers: number | null
    usageCountingSince: string | null
    paidUsers: number
    paidSharePct: number
    trialUsers: number
    downloadsTotal: number
    cdnDownloads: number
    githubDownloadsDelta: number | null
    prevDownloadsTotal: number | null
    downloadsCountingSince: string | null
    pageViews: number
    avgDailyVisitors: number
    prevPageViews: number | null
    viewsCountingSince: string | null
  }
  findings: UsageFinding[]
  monthly: MonthlyUsageDatum[] | null
  users: {
    countingSince: string | null
    dailyActive: Array<{ dateKey: string; label: string; count: number }>
    dailyWords: Array<{ dateKey: string; label: string; count: number }>
    funnel: Array<{ key: string; label: string; count: number; pct: number }>
    activeDaysBuckets: Array<{ label: string; count: number }>
  }
  downloads: {
    githubSnapshotDateKey: string | null
    cdnCountingSince: string | null
    dailyCdnDownloads: Array<{
      dateKey: string
      label: string
      total: number
      web: number
      app: number
    }>
    githubByPlatform: Array<{ platform: AppPlatformId; label: string; count: number }>
    versions: Array<{
      version: string
      publishedLabel: string
      github: number
      cdn: number
      cdnWeb: number
      cdnApp: number
    }>
  }
  views: {
    countingSince: string | null
    dailyViews: Array<{ dateKey: string; label: string; views: number; visitors: number }>
    pages: Array<{ route: string; label: string; views: number }>
  }
}

function buildActiveDaysBuckets(
  days: UsageRangeDays | null,
  countsByDays: Map<number, number>,
): Array<{ label: string; count: number }> {
  if (days === 7) {
    return Array.from({ length: 7 }, (_, i) => {
      const d = i + 1
      return { label: `${d} 天`, count: countsByDays.get(d) ?? 0 }
    })
  }
  const ranges: ReadonlyArray<{ label: string; min: number; max: number }> = days === 90
    ? [
        { label: '1 天', min: 1, max: 1 },
        { label: '2–5 天', min: 2, max: 5 },
        { label: '6–14 天', min: 6, max: 14 },
        { label: '15–30 天', min: 15, max: 30 },
        { label: '31–60 天', min: 31, max: 60 },
        { label: '61–90 天', min: 61, max: 90 },
      ]
    : [
        { label: '1 天', min: 1, max: 1 },
        { label: '2–3 天', min: 2, max: 3 },
        { label: '4–7 天', min: 4, max: 7 },
        { label: '8–14 天', min: 8, max: 14 },
        { label: '15–21 天', min: 15, max: 21 },
        days === 30
          ? { label: '22–30 天', min: 22, max: 30 }
          : { label: '22–31 天', min: 22, max: 31 },
      ]
  return ranges.map(bucket => {
    let total = 0
    for (const [d, c] of countsByDays.entries()) {
      if (d >= bucket.min && d <= bucket.max) total += c
    }
    return { label: bucket.label, count: total }
  })
}

function maxDateKey(a: string | null, b: string | null): string | null {
  if (!a) return b
  if (!b) return a
  return a > b ? a : b
}

function minDateKey(a: string | null, b: string | null): string | null {
  if (!a) return b
  if (!b) return a
  return a < b ? a : b
}

function computeGithubDelta(
  latestRows: ReadonlyArray<{ name: string; count: number }>,
  baselineRows: ReadonlyArray<{ name: string; count: number }>,
): number {
  const baseline = new Map<string, number>()
  for (const row of baselineRows) {
    baseline.set(row.name, row.count)
  }
  let delta = 0
  for (const row of latestRows) {
    const prev = baseline.get(row.name) ?? 0
    if (row.count > prev) delta += row.count - prev
  }
  return delta
}

function pruneAdminUsageCache(todayDateKey: string, nowMs: number) {
  for (const [key, entry] of adminUsageCache.entries()) {
    if (entry.todayDateKey !== todayDateKey || nowMs < entry.computedAtMs || nowMs >= entry.expiresAtMs) {
      adminUsageCache.delete(key)
    }
  }
}

function setAdminUsageCacheEntry(cacheKey: string, entry: CachedAdminUsage, nowMs: number) {
  pruneAdminUsageCache(entry.todayDateKey, nowMs)
  adminUsageCache.delete(cacheKey)
  adminUsageCache.set(cacheKey, entry)
  while (adminUsageCache.size > ADMIN_USAGE_CACHE_MAX_ENTRIES) {
    const oldestKey = adminUsageCache.keys().next().value
    if (oldestKey === undefined) break
    adminUsageCache.delete(oldestKey)
  }
}

export async function getAdminUsageStats(options: {
  days?: UsageRangeDays
  month?: string
  now?: Date
  fetchImpl?: typeof fetch
  skipExternalSync?: boolean
}): Promise<AdminUsageResponse> {
  if (options.days !== undefined && options.month !== undefined) {
    throw new InvalidUsageRangeError('不能同时指定天数和月份')
  }

  const now = options.now ?? new Date()
  const nowMs = now.getTime()
  const { dateKey: todayKey, monthKey: currentMonthKey } = aiCalendar(now)

  let period: UsagePeriod
  let cacheKey: string
  if (options.month !== undefined) {
    if (!isValidMonthKey(options.month)) {
      throw new InvalidUsageRangeError('无效的月份格式，请使用 YYYY-MM')
    }
    if (options.month > currentMonthKey) {
      throw new InvalidUsageRangeError('不能查询未来月份')
    }
    period = buildUsagePeriod({ month: options.month }, todayKey)
    cacheKey = `month:${options.month}`
  } else {
    const days = options.days ?? 7
    period = buildUsagePeriod({ days }, todayKey)
    cacheKey = `days:${days}`
  }

  pruneAdminUsageCache(todayKey, nowMs)
  const cached = adminUsageCache.get(cacheKey)
  if (
    cached
    && cached.todayDateKey === todayKey
    && nowMs >= cached.computedAtMs
    && nowMs < cached.expiresAtMs
  ) {
    return cached.value
  }

  const inflightKey = `${cacheKey}:${todayKey}`
  const existingInflight = inflightAdminUsage.get(inflightKey)
  if (existingInflight) {
    return existingInflight
  }

  const epoch = runtimeStateEpoch
  const promise = computeAdminUsageStats({
    period,
    now,
    todayKey,
    fetchImpl: options.fetchImpl,
    skipExternalSync: options.skipExternalSync,
  })
    .then(result => {
      if (epoch === runtimeStateEpoch) {
        setAdminUsageCacheEntry(
          cacheKey,
          {
            todayDateKey: todayKey,
            computedAtMs: nowMs,
            expiresAtMs: nowMs + ADMIN_USAGE_CACHE_TTL_MS,
            value: result,
          },
          nowMs,
        )
      }
      return result
    })
    .finally(() => {
      if (inflightAdminUsage.get(inflightKey) === promise) {
        inflightAdminUsage.delete(inflightKey)
      }
    })

  inflightAdminUsage.set(inflightKey, promise)
  return promise
}

async function computeAdminUsageStats(options: {
  period: UsagePeriod
  now: Date
  todayKey: string
  fetchImpl?: typeof fetch
  skipExternalSync?: boolean
}): Promise<AdminUsageResponse> {
  const { period, now, todayKey } = options
  const { startKey, endKey, prevStartKey, prevEndKey } = period
  const currentMonthKey = todayKey.slice(0, 7)
  const last7StartKey = shiftDateKey(todayKey, -6)
  const yesterdayKey = shiftDateKey(todayKey, -1)
  const priorWordsStartKey = shiftDateKey(todayKey, -7)

  // Rollover any previous-day visitor marks before reading aggregates.
  await finalizePastVisitors(todayKey)

  const shouldSyncExternal =
    options.skipExternalSync === false
    || (options.skipExternalSync === undefined && !process.env.VITEST && process.env.NODE_ENV !== 'test')

  if (shouldSyncExternal || options.fetchImpl) {
    await syncCdnDownloads({ now, fetchImpl: options.fetchImpl })
    const bypassCooldown = Boolean(options.fetchImpl)
    if (isGithubSyncDue(now, bypassCooldown) || inflightGithubSync) {
      const existingTodayGithub = await prisma.dailyMetric.findFirst({
        where: { kind: 'github', dateKey: todayKey },
        select: { dateKey: true },
      })
      if (existingTodayGithub) {
        // Answer immediately from today's stored snapshot; refresh in background for the next minute.
        if (isGithubSyncDue(now, bypassCooldown)) {
          void syncGithubReleaseDownloads({
            now,
            fetchImpl: options.fetchImpl,
            bypassCooldown,
          }).catch(() => false)
        }
      } else {
        await syncGithubReleaseDownloads({
          now,
          fetchImpl: options.fetchImpl,
          bypassCooldown,
        }).catch(() => false)
      }
    }
  }

  // Probe earliest recorded dates up front so month bounds can be validated before heavy queries.
  const [earliestBeforeStartRow, earliestMetricsByKind] = await Promise.all([
    prisma.aiUsageDaily.aggregate({
      where: { dateKey: { lt: WORD_COMMITS_START_DATE }, wordCommits: { gt: 0 } },
      _min: { dateKey: true },
    }),
    prisma.dailyMetric.groupBy({
      by: ['kind'],
      _min: { dateKey: true },
    }),
  ])

  const earliestByKind = new Map<string, string>()
  for (const row of earliestMetricsByKind) {
    if (row._min.dateKey) earliestByKind.set(row.kind, row._min.dateKey)
  }

  const usageCountingStart = earliestBeforeStartRow._min.dateKey ?? WORD_COMMITS_START_DATE
  const earliestAnyDay = [
    usageCountingStart,
    earliestByKind.get('page') ?? null,
    earliestByKind.get('visitors') ?? null,
    earliestByKind.get('download') ?? null,
    earliestByKind.get('github') ?? null,
    todayKey,
  ].reduce<string>((minKey, candidate) => (candidate && candidate < minKey ? candidate : minKey), todayKey)
  const firstMonth = earliestAnyDay.slice(0, 7)

  if (period.month && period.month < firstMonth) {
    throw new InvalidUsageRangeError('所选月份早于最早统计月份')
  }

  const usageCountingSinceNote = startKey < usageCountingStart ? usageCountingStart : null
  const hasFullPrevUsage = usageCountingStart <= prevStartKey
  const effectiveRangeStart = maxDateKey(startKey, usageCountingStart)!
  const effectiveLast7Start = maxDateKey(last7StartKey, usageCountingStart)!
  const effectiveDailyStart = period.isRunning
    ? maxDateKey(minDateKey(startKey, priorWordsStartKey)!, usageCountingStart)!
    : effectiveRangeStart

  const twelveMonthsAgo = shiftMonthKey(currentMonthKey, -11)
  const monthlyStartMonth = firstMonth > twelveMonthsAgo ? firstMonth : twelveMonthsAgo
  const monthlyWindowMonths = period.kind === 'month'
    ? buildMonthRange(monthlyStartMonth, currentMonthKey)
    : []
  const monthlyWindowStartDateKey = `${monthlyStartMonth}-01`
  const monthlyUsageStartDateKey = maxDateKey(monthlyWindowStartDateKey, usageCountingStart)!

  const [
    totalUsers,
    usedOnceResult,
    paidAndTrialResult,
    activeDaysInRangeRows,
    activeDays7dRows,
    dailyUsageRows,
    prevActiveUsersResult,
    pageRowsInRange,
    prevPageViewsAgg,
    visitorRowsInRange,
    todayVisitorsCount,
    downloadRowsInRange,
    prevDownloadsAgg,
    latestGithubDateRow,
    baselineGithubDateRow,
    prevEndGithubDateRow,
    prevBaselineGithubDateRow,
    releaseCatalog,
    monthlyUsageRows,
    monthlyMetricRows,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.$queryRaw<{ count: number }[]>`
      SELECT COUNT(DISTINCT "userId")::int AS count
      FROM "AiUsageDaily"
      WHERE "dateKey" >= ${usageCountingStart}
        AND "dateKey" <= ${todayKey}
        AND "wordCommits" > 0
    `,
    prisma.$queryRaw<{
      paidUsers: number
      totalTrials: number
      trialPaidUsers: number
      endedUnpaidTrials: number
    }[]>`
      WITH paid_users AS (
        SELECT DISTINCT "userId"
        FROM "PaymentOrder"
        WHERE "status" = 'PAID'
          AND "amountFen" > 0
          AND "purpose" <> 'SPONSOR'
      ),
      trial_stats AS (
        SELECT
          COUNT(*)::int AS "totalTrials",
          COUNT(*) FILTER (WHERE p."userId" IS NOT NULL)::int AS "trialPaidUsers",
          COUNT(*) FILTER (
            WHERE p."userId" IS NULL
              AND NOT (
                us."status" IN ('TRIAL', 'ACTIVE')
                AND us."startsAt" <= ${now}
                AND (us."expiresAt" IS NULL OR us."expiresAt" > ${now})
              )
          )::int AS "endedUnpaidTrials"
        FROM "UserSubscription" us
        LEFT JOIN paid_users p ON p."userId" = us."userId"
        WHERE us."trialClaimedAt" IS NOT NULL
           OR us."tier" = 'trial'
           OR us."source" = 'TRIAL'
      )
      SELECT
        (SELECT COUNT(*)::int FROM paid_users) AS "paidUsers",
        ts."totalTrials",
        ts."trialPaidUsers",
        ts."endedUnpaidTrials"
      FROM trial_stats ts
    `,
    effectiveRangeStart <= endKey
      ? prisma.$queryRaw<{ activeDays: number; userCount: number }[]>`
          SELECT active_days::int AS "activeDays", COUNT(*)::int AS "userCount"
          FROM (
            SELECT "userId", COUNT(*) AS active_days
            FROM "AiUsageDaily"
            WHERE "dateKey" >= ${effectiveRangeStart}
              AND "dateKey" <= ${endKey}
              AND "wordCommits" > 0
            GROUP BY "userId"
          ) sub
          GROUP BY active_days
          ORDER BY active_days
        `
      : Promise.resolve([]),
    !period.isRunning || period.days === 7
      ? Promise.resolve(null)
      : prisma.$queryRaw<{ activeDays: number; userCount: number }[]>`
          SELECT active_days::int AS "activeDays", COUNT(*)::int AS "userCount"
          FROM (
            SELECT "userId", COUNT(*) AS active_days
            FROM "AiUsageDaily"
            WHERE "dateKey" >= ${effectiveLast7Start}
              AND "dateKey" <= ${todayKey}
              AND "wordCommits" > 0
            GROUP BY "userId"
          ) sub
          GROUP BY active_days
          ORDER BY active_days
        `,
    effectiveDailyStart <= endKey
      ? prisma.$queryRaw<{ dateKey: string; activeUsers: number; wordCommits: number }[]>`
          SELECT
            "dateKey",
            COUNT(*)::int AS "activeUsers",
            COALESCE(SUM("wordCommits"), 0)::int AS "wordCommits"
          FROM "AiUsageDaily"
          WHERE "dateKey" >= ${effectiveDailyStart}
            AND "dateKey" <= ${endKey}
            AND "wordCommits" > 0
          GROUP BY "dateKey"
          ORDER BY "dateKey" ASC
        `
      : Promise.resolve([]),
    hasFullPrevUsage
      ? prisma.$queryRaw<{ count: number }[]>`
          SELECT COUNT(DISTINCT "userId")::int AS count
          FROM "AiUsageDaily"
          WHERE "dateKey" >= ${prevStartKey}
            AND "dateKey" <= ${prevEndKey}
            AND "wordCommits" > 0
        `
      : Promise.resolve([{ count: 0 }]),
    prisma.dailyMetric.findMany({
      where: { kind: 'page', dateKey: { gte: startKey, lte: endKey } },
      select: { dateKey: true, name: true, count: true },
    }),
    prisma.dailyMetric.aggregate({
      where: { kind: 'page', dateKey: { gte: prevStartKey, lte: prevEndKey } },
      _sum: { count: true },
    }),
    prisma.dailyMetric.findMany({
      where: {
        kind: 'visitors',
        dateKey: { gte: startKey, lte: endKey === todayKey ? yesterdayKey : endKey },
      },
      select: { dateKey: true, count: true },
    }),
    endKey === todayKey
      ? prisma.dailyVisitor.count({ where: { dateKey: todayKey } })
      : Promise.resolve(0),
    prisma.dailyMetric.findMany({
      where: { kind: 'download', dateKey: { gte: startKey, lte: endKey } },
      select: { dateKey: true, name: true, count: true },
    }),
    prisma.dailyMetric.aggregate({
      where: { kind: 'download', dateKey: { gte: prevStartKey, lte: prevEndKey } },
      _sum: { count: true },
    }),
    prisma.dailyMetric.findFirst({
      where: { kind: 'github', dateKey: { lte: endKey } },
      orderBy: { dateKey: 'desc' },
      select: { dateKey: true },
    }),
    prisma.dailyMetric.findFirst({
      where: { kind: 'github', dateKey: { lt: startKey } },
      orderBy: { dateKey: 'desc' },
      select: { dateKey: true },
    }),
    prisma.dailyMetric.findFirst({
      where: { kind: 'github', dateKey: { lte: prevEndKey } },
      orderBy: { dateKey: 'desc' },
      select: { dateKey: true },
    }),
    prisma.dailyMetric.findFirst({
      where: { kind: 'github', dateKey: { lt: prevStartKey } },
      orderBy: { dateKey: 'desc' },
      select: { dateKey: true },
    }),
    shouldSyncExternal
      ? fetchAppReleasesCatalog(options.fetchImpl).catch(() => null)
      : Promise.resolve(null),
    period.kind === 'month' && monthlyUsageStartDateKey <= todayKey
      ? prisma.$queryRaw<{ month: string; activeUsers: number; wordCommits: number }[]>`
          SELECT
            LEFT("dateKey", 7) AS "month",
            COUNT(DISTINCT "userId")::int AS "activeUsers",
            COALESCE(SUM("wordCommits"), 0)::int AS "wordCommits"
          FROM "AiUsageDaily"
          WHERE "dateKey" >= ${monthlyUsageStartDateKey}
            AND "dateKey" <= ${todayKey}
            AND "wordCommits" > 0
          GROUP BY LEFT("dateKey", 7)
          ORDER BY "month" ASC
        `
      : Promise.resolve(null),
    period.kind === 'month'
      ? prisma.$queryRaw<{ bucket: string; kind: string; name: string; count: number }[]>`
          WITH page_dl AS (
            SELECT
              LEFT("dateKey", 7) AS "bucket",
              "kind",
              '' AS "name",
              COALESCE(SUM("count"), 0)::int AS "count"
            FROM "daily_metrics"
            WHERE "kind" IN ('page', 'download')
              AND "dateKey" >= ${monthlyWindowStartDateKey}
              AND "dateKey" <= ${todayKey}
            GROUP BY LEFT("dateKey", 7), "kind"
          ),
          gh_dates AS (
            SELECT MAX("dateKey") AS "dateKey"
            FROM "daily_metrics"
            WHERE "kind" = 'github'
              AND "dateKey" >= ${monthlyWindowStartDateKey}
              AND "dateKey" <= ${todayKey}
            GROUP BY LEFT("dateKey", 7)
            UNION
            SELECT MAX("dateKey") AS "dateKey"
            FROM "daily_metrics"
            WHERE "kind" = 'github'
              AND "dateKey" < ${monthlyWindowStartDateKey}
            UNION
            SELECT MIN("dateKey") AS "dateKey"
            FROM "daily_metrics"
            WHERE "kind" = 'github'
              AND "dateKey" <= ${todayKey}
          ),
          gh_snaps AS (
            SELECT dm."dateKey" AS "bucket", 'github' AS "kind", dm."name", dm."count"
            FROM "daily_metrics" dm
            INNER JOIN gh_dates gd ON gd."dateKey" = dm."dateKey"
            WHERE dm."kind" = 'github'
              AND gd."dateKey" IS NOT NULL
          )
          SELECT "bucket", "kind", "name", "count" FROM page_dl
          UNION ALL
          SELECT "bucket", "kind", "name", "count" FROM gh_snaps
        `
      : Promise.resolve(null),
  ])

  // Active users & distribution
  const rangeDistMap = new Map<number, number>()
  let activeUsersInRange = 0
  for (const row of activeDaysInRangeRows) {
    rangeDistMap.set(row.activeDays, row.userCount)
    activeUsersInRange += row.userCount
  }

  const dist7dRows = period.days === 7 ? activeDaysInRangeRows : (activeDays7dRows ?? [])
  let activeUsers7d = 0
  let heavyUsers7d = 0
  for (const row of dist7dRows) {
    activeUsers7d += row.userCount
    if (row.activeDays >= 4) heavyUsers7d += row.userCount
  }

  const dailyUsageMap = new Map<string, { activeUsers: number; wordCommits: number }>()
  for (const row of dailyUsageRows) {
    dailyUsageMap.set(row.dateKey, {
      activeUsers: row.activeUsers,
      wordCommits: row.wordCommits,
    })
  }

  const effectiveUsageChartStart = startKey < usageCountingStart ? usageCountingStart : startKey
  const usageChartDates = effectiveUsageChartStart <= endKey
    ? buildDateRange(effectiveUsageChartStart, endKey)
    : []
  const dailyActive = usageChartDates.map(dk => ({
    dateKey: dk,
    label: formatAxisDate(dk),
    count: dailyUsageMap.get(dk)?.activeUsers ?? 0,
  }))
  const dailyWords = usageChartDates.map(dk => ({
    dateKey: dk,
    label: formatAxisDate(dk),
    count: dailyUsageMap.get(dk)?.wordCommits ?? 0,
  }))

  // Paid & trials & funnel
  const usedOnceUsers = usedOnceResult[0]?.count ?? 0
  const paidUsers = paidAndTrialResult[0]?.paidUsers ?? 0
  const totalTrialUsers = paidAndTrialResult[0]?.totalTrials ?? 0
  const trialPaidUsers = paidAndTrialResult[0]?.trialPaidUsers ?? 0
  const endedUnpaidTrialUsers = paidAndTrialResult[0]?.endedUnpaidTrials ?? 0
  const pctOfTotal = (value: number) => (totalUsers > 0 ? Math.round((value / totalUsers) * 100) : 0)

  const usedRangeLabel = period.kind === 'days'
    ? `近 ${period.days} 天在用`
    : `${period.label}在用`
  const funnel = [
    { key: 'registered', label: '注册账号', count: totalUsers, pct: totalUsers > 0 ? 100 : 0 },
    { key: 'used_once', label: '用过一次', count: usedOnceUsers, pct: pctOfTotal(usedOnceUsers) },
    { key: 'used_range', label: usedRangeLabel, count: activeUsersInRange, pct: pctOfTotal(activeUsersInRange) },
    { key: 'trial', label: '试用过 AI', count: totalTrialUsers, pct: pctOfTotal(totalTrialUsers) },
    { key: 'paid', label: '付费', count: paidUsers, pct: pctOfTotal(paidUsers) },
  ]

  // GitHub snapshots
  const latestGithubDate = latestGithubDateRow?.dateKey ?? null
  const earliestGithubDate = earliestByKind.get('github') ?? null
  const githubBaselineDate = baselineGithubDateRow?.dateKey
    ?? (earliestGithubDate && latestGithubDate && earliestGithubDate < latestGithubDate ? earliestGithubDate : null)

  const githubDatesToFetch = new Set<string>()
  if (latestGithubDate) githubDatesToFetch.add(latestGithubDate)
  if (githubBaselineDate) githubDatesToFetch.add(githubBaselineDate)
  if (prevEndGithubDateRow?.dateKey) githubDatesToFetch.add(prevEndGithubDateRow.dateKey)
  if (prevBaselineGithubDateRow?.dateKey) githubDatesToFetch.add(prevBaselineGithubDateRow.dateKey)

  const githubSnapshotRows = githubDatesToFetch.size > 0
    ? await prisma.dailyMetric.findMany({
        where: { kind: 'github', dateKey: { in: Array.from(githubDatesToFetch) } },
        select: { dateKey: true, name: true, count: true },
      })
    : []

  const githubRowsByDate = new Map<string, Array<{ name: string; count: number }>>()
  for (const row of githubSnapshotRows) {
    const list = githubRowsByDate.get(row.dateKey) ?? []
    list.push({ name: row.name, count: row.count })
    githubRowsByDate.set(row.dateKey, list)
  }

  const latestGithubRows = latestGithubDate ? (githubRowsByDate.get(latestGithubDate) ?? []) : []
  const baselineGithubRows = githubBaselineDate ? (githubRowsByDate.get(githubBaselineDate) ?? []) : []
  const githubDownloadsDelta = latestGithubDate && githubBaselineDate
    ? computeGithubDelta(latestGithubRows, baselineGithubRows)
    : null

  const githubByPlatformMap = new Map<AppPlatformId, number>()
  const githubByVersionMap = new Map<string, number>()
  for (const row of latestGithubRows) {
    const [version, platform] = row.name.split('|')
    if (version) {
      githubByVersionMap.set(version, (githubByVersionMap.get(version) ?? 0) + row.count)
    }
    if (ALL_PLATFORMS.includes(platform as AppPlatformId)) {
      const pid = platform as AppPlatformId
      githubByPlatformMap.set(pid, (githubByPlatformMap.get(pid) ?? 0) + row.count)
    }
  }

  const githubByPlatform = ALL_PLATFORMS
    .map(platform => ({
      platform,
      label: PLATFORM_LABELS[platform],
      count: githubByPlatformMap.get(platform) ?? 0,
    }))
    .sort((a, b) => b.count - a.count)

  // CDN downloads in range (totals, per-version, and per-day)
  let cdnDownloads = 0
  let webCdnDownloads = 0
  const cdnByVersionMap = new Map<string, { total: number; web: number; app: number }>()
  const cdnByDayMap = new Map<string, { total: number; web: number; app: number }>()
  for (const row of downloadRowsInRange) {
    cdnDownloads += row.count
    const [version, , client] = row.name.split('|')
    const isWeb = client !== 'app'
    if (isWeb) webCdnDownloads += row.count

    const dayEntry = cdnByDayMap.get(row.dateKey) ?? { total: 0, web: 0, app: 0 }
    dayEntry.total += row.count
    if (isWeb) dayEntry.web += row.count
    else dayEntry.app += row.count
    cdnByDayMap.set(row.dateKey, dayEntry)

    if (version) {
      const entry = cdnByVersionMap.get(version) ?? { total: 0, web: 0, app: 0 }
      entry.total += row.count
      if (isWeb) entry.web += row.count
      else entry.app += row.count
      cdnByVersionMap.set(version, entry)
    }
  }

  const publishedAtByVersion = new Map<string, string>()
  if (releaseCatalog) {
    for (const rel of releaseCatalog.releases) {
      if (rel.publishedAt) publishedAtByVersion.set(rel.version, rel.publishedAt)
    }
  }

  const allVersions = new Set<string>([
    ...githubByVersionMap.keys(),
    ...cdnByVersionMap.keys(),
  ])
  const versions = Array.from(allVersions)
    .sort((a, b) => {
      const pa = parseFlutterTag(`v${a}`)
      const pb = parseFlutterTag(`v${b}`)
      if (pa && pb) return compareSemver(pb.semver, pa.semver)
      return b.localeCompare(a)
    })
    .slice(0, 12)
    .map(version => {
      const cdn = cdnByVersionMap.get(version)
      return {
        version,
        publishedLabel: formatReleaseDateZh(publishedAtByVersion.get(version) ?? ''),
        github: githubByVersionMap.get(version) ?? 0,
        cdn: cdn?.total ?? 0,
        cdnWeb: cdn?.web ?? 0,
        cdnApp: cdn?.app ?? 0,
      }
    })

  // Download counting-since, daily CDN series & previous period check
  const earliestCdnDate = earliestByKind.get('download') ?? null
  const cdnPartialStart = earliestCdnDate && earliestCdnDate > startKey ? earliestCdnDate : null
  const effectiveCdnChartStart = earliestCdnDate && earliestCdnDate > startKey
    ? earliestCdnDate
    : startKey
  const cdnChartDates = earliestCdnDate && effectiveCdnChartStart <= endKey
    ? buildDateRange(effectiveCdnChartStart, endKey)
    : []
  const dailyCdnDownloads = cdnChartDates.map(dk => {
    const entry = cdnByDayMap.get(dk)
    return {
      dateKey: dk,
      label: formatAxisDate(dk),
      total: entry?.total ?? 0,
      web: entry?.web ?? 0,
      app: entry?.app ?? 0,
    }
  })

  const earliestDownloadDate = minDateKey(
    earliestCdnDate,
    githubDownloadsDelta !== null ? earliestGithubDate : null,
  )
  const downloadsCountingSince = earliestDownloadDate && earliestDownloadDate > startKey
    ? earliestDownloadDate
    : null

  const hasFullPrevCdn = earliestCdnDate !== null && earliestCdnDate <= prevStartKey
  const hasFullPrevGithub = Boolean(
    earliestGithubDate !== null
    && earliestGithubDate < prevStartKey
    && prevEndGithubDateRow?.dateKey
    && prevBaselineGithubDateRow?.dateKey,
  )
  const prevDownloadsTotal = hasFullPrevCdn && (!earliestGithubDate || hasFullPrevGithub)
    ? (prevDownloadsAgg._sum.count ?? 0) + (
        prevEndGithubDateRow?.dateKey && prevBaselineGithubDateRow?.dateKey
          ? computeGithubDelta(
              githubRowsByDate.get(prevEndGithubDateRow.dateKey) ?? [],
              githubRowsByDate.get(prevBaselineGithubDateRow.dateKey) ?? [],
            )
          : 0
      )
    : null

  // Website views & visitors
  const earliestPageDate = earliestByKind.get('page') ?? null
  const earliestVisitorMetricDate = earliestByKind.get('visitors') ?? null
  const earliestViewDate = minDateKey(
    minDateKey(earliestPageDate, earliestVisitorMetricDate),
    todayVisitorsCount > 0 ? todayKey : null,
  )
  const viewsCountingSince = earliestViewDate && earliestViewDate > startKey ? earliestViewDate : null
  const hasFullPrevViews = earliestPageDate !== null && earliestPageDate <= prevStartKey

  const viewsByDay = new Map<string, number>()
  const viewsByRoute = new Map<string, number>()
  let totalPageViews = 0
  for (const row of pageRowsInRange) {
    totalPageViews += row.count
    viewsByDay.set(row.dateKey, (viewsByDay.get(row.dateKey) ?? 0) + row.count)
    viewsByRoute.set(row.name, (viewsByRoute.get(row.name) ?? 0) + row.count)
  }

  const visitorsByDay = new Map<string, number>()
  for (const row of visitorRowsInRange) {
    visitorsByDay.set(row.dateKey, (visitorsByDay.get(row.dateKey) ?? 0) + row.count)
  }
  if (endKey === todayKey && todayVisitorsCount > 0) {
    visitorsByDay.set(todayKey, (visitorsByDay.get(todayKey) ?? 0) + todayVisitorsCount)
  }

  const effectiveViewChartStart = earliestViewDate && earliestViewDate > startKey
    ? earliestViewDate
    : startKey
  const viewChartDates = earliestViewDate && effectiveViewChartStart <= endKey
    ? buildDateRange(effectiveViewChartStart, endKey)
    : []
  const dailyViews = viewChartDates.map(dk => ({
    dateKey: dk,
    label: formatAxisDate(dk),
    views: viewsByDay.get(dk) ?? 0,
    visitors: visitorsByDay.get(dk) ?? 0,
  }))

  const totalVisitorsInRange = dailyViews.reduce((sum, d) => sum + d.visitors, 0)
  const avgDailyVisitors = dailyViews.length > 0
    ? Math.round(totalVisitorsInRange / dailyViews.length)
    : 0

  const namedPages = Array.from(viewsByRoute.entries())
    .filter(([route]) => route !== OTHER_ROUTE_NAME)
    .sort((a, b) => b[1] - a[1])
  const otherViews = viewsByRoute.get(OTHER_ROUTE_NAME) ?? 0
  const maxNamedDisplay = 7
  const displayedNamed = namedPages.slice(0, maxNamedDisplay)
  const tailOtherViews = namedPages.slice(maxNamedDisplay).reduce((sum, [, c]) => sum + c, 0)
  const combinedOtherViews = otherViews + tailOtherViews
  const pages = [
    ...displayedNamed.map(([route, views]) => ({
      route,
      label: formatRouteLabel(route),
      views,
    })),
    ...(combinedOtherViews > 0
      ? [{ route: OTHER_ROUTE_NAME, label: OTHER_ROUTE_NAME, views: combinedOtherViews }]
      : []),
  ]

  // Build monthly overview series (only for 按月 mode)
  let monthly: MonthlyUsageDatum[] | null = null
  if (period.kind === 'month') {
    const monthlyUsageMap = new Map<string, { activeUsers: number; wordCommits: number }>()
    for (const row of monthlyUsageRows ?? []) {
      if (row.month) {
        monthlyUsageMap.set(row.month, {
          activeUsers: row.activeUsers,
          wordCommits: row.wordCommits,
        })
      }
    }

    const monthlyPageMap = new Map<string, number>()
    const monthlyCdnMap = new Map<string, number>()
    const monthlyGithubRowsByDate = new Map<string, Array<{ name: string; count: number }>>()
    for (const row of monthlyMetricRows ?? []) {
      if (!row.bucket || !row.kind) continue
      if (row.kind === 'page') {
        monthlyPageMap.set(row.bucket, row.count)
      } else if (row.kind === 'download') {
        monthlyCdnMap.set(row.bucket, row.count)
      } else if (row.kind === 'github') {
        const list = monthlyGithubRowsByDate.get(row.bucket) ?? []
        list.push({ name: row.name, count: row.count })
        monthlyGithubRowsByDate.set(row.bucket, list)
      }
    }
    const sortedMonthlyGithubDates = Array.from(monthlyGithubRowsByDate.keys()).sort()
    const earliestGithubForMonthly = sortedMonthlyGithubDates[0] ?? earliestGithubDate

    monthly = monthlyWindowMonths.map(m => {
      const mStart = `${m}-01`
      const mEnd = m === currentMonthKey ? todayKey : monthLastDateKey(m)
      const [yearNum, monthNum] = m.split('-').map(Number)

      const usageStarted = usageCountingStart <= mEnd
      const usageRow = monthlyUsageMap.get(m)
      const activeUsers = usageStarted ? (usageRow?.activeUsers ?? 0) : null
      const wordCommits = usageStarted ? (usageRow?.wordCommits ?? 0) : null

      let latestGhDate: string | null = null
      let prevGhDate: string | null = null
      for (const dk of sortedMonthlyGithubDates) {
        if (dk <= mEnd) latestGhDate = dk
        if (dk < mStart) prevGhDate = dk
      }
      const baselineGhDate = prevGhDate
        ?? (earliestGithubForMonthly && latestGhDate && earliestGithubForMonthly < latestGhDate
          ? earliestGithubForMonthly
          : null)
      const ghDelta = latestGhDate && baselineGhDate
        ? computeGithubDelta(
            monthlyGithubRowsByDate.get(latestGhDate) ?? [],
            monthlyGithubRowsByDate.get(baselineGhDate) ?? [],
          )
        : null
      const cdnStarted = earliestCdnDate !== null && earliestCdnDate <= mEnd
      const downloads = cdnStarted || ghDelta !== null
        ? (monthlyCdnMap.get(m) ?? 0) + (ghDelta ?? 0)
        : null

      const pageStarted = earliestPageDate !== null && earliestPageDate <= mEnd
      const pageViews = pageStarted ? (monthlyPageMap.get(m) ?? 0) : null

      return {
        month: m,
        label: `${monthNum}月`,
        fullLabel: `${yearNum} 年 ${monthNum} 月`,
        activeUsers,
        wordCommits,
        downloads,
        pageViews,
      }
    })
  }

  // Build findings inputs
  const usageDaysRecorded7d = period.isRunning
    ? buildDateRange(last7StartKey, todayKey).filter(dk => dk >= usageCountingStart).length
    : 0
  const yesterdayRecorded = period.isRunning && yesterdayKey >= usageCountingStart
    ? { dateKey: yesterdayKey, words: dailyUsageMap.get(yesterdayKey)?.wordCommits ?? 0 }
    : null
  const priorDaysBeforeYesterday = period.isRunning
    ? buildDateRange(priorWordsStartKey, shiftDateKey(yesterdayKey, -1))
        .filter(dk => dk >= usageCountingStart)
        .map(dk => dailyUsageMap.get(dk)?.wordCommits ?? 0)
    : []
  const topNamed = namedPages[0]
    ? { route: namedPages[0][0], label: formatRouteLabel(namedPages[0][0]), views: namedPages[0][1] }
    : null

  const prevActiveUsers = hasFullPrevUsage ? (prevActiveUsersResult[0]?.count ?? 0) : null
  const prevPageViews = hasFullPrevViews ? (prevPageViewsAgg._sum.count ?? 0) : null
  const pagePartialStart = earliestPageDate && earliestPageDate > startKey ? earliestPageDate : null
  const installConversionComparable =
    earliestPageDate !== null
    && earliestCdnDate !== null
    && pagePartialStart === cdnPartialStart

  const findings = buildUsageFindings({
    days: period.days ?? undefined,
    period: {
      kind: period.kind,
      label: period.label,
      prevLabel: period.prevLabel,
      isRunning: period.isRunning,
    },
    activeUsers7d,
    heavyUsers7d,
    usageDaysRecorded7d,
    yesterday: yesterdayRecorded,
    priorDaysBeforeYesterday,
    activeUsersInRange,
    prevActiveUsers,
    totalTrialUsers,
    endedUnpaidTrialUsers,
    trialPaidUsers,
    installPageViews: viewsByRoute.get('/install') ?? 0,
    webCdnDownloads,
    installConversionComparable,
    totalPageViews,
    topNamedPage: topNamed,
  })

  return {
    days: period.days,
    month: period.month,
    generatedAt: now.toISOString(),
    todayDateKey: todayKey,
    rangeStartKey: startKey,
    rangeEndKey: endKey,
    comparisonTarget: period.comparisonTarget,
    availableMonths: {
      first: firstMonth,
      last: currentMonthKey,
    },
    kpis: {
      activeUsers: activeUsersInRange,
      totalUsers,
      activeUserSharePct: pctOfTotal(activeUsersInRange),
      prevActiveUsers,
      usageCountingSince: usageCountingSinceNote,
      paidUsers,
      paidSharePct: pctOfTotal(paidUsers),
      trialUsers: totalTrialUsers,
      downloadsTotal: cdnDownloads + (githubDownloadsDelta ?? 0),
      cdnDownloads,
      githubDownloadsDelta,
      prevDownloadsTotal,
      downloadsCountingSince,
      pageViews: totalPageViews,
      avgDailyVisitors,
      prevPageViews,
      viewsCountingSince,
    },
    findings,
    monthly,
    users: {
      countingSince: usageCountingSinceNote,
      dailyActive,
      dailyWords,
      funnel,
      activeDaysBuckets: buildActiveDaysBuckets(period.days, rangeDistMap),
    },
    downloads: {
      githubSnapshotDateKey: latestGithubDate,
      cdnCountingSince: cdnPartialStart,
      dailyCdnDownloads,
      githubByPlatform,
      versions,
    },
    views: {
      countingSince: viewsCountingSince,
      dailyViews,
      pages,
    },
  }
}

export { formatMonthDayZh }
