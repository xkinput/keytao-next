import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import type { MarketItemKind, MarketItemStatus, MarketReportReason } from '@prisma/client'
import { AuthInfrastructureError, getSession } from '@/lib/auth'
import { checkIsAdmin } from '@/lib/adminAuth'
import {
  InvalidJsonBodyError,
  readLimitedJson,
  RequestBodyTimeoutError,
  RequestBodyTooLargeError,
} from '@/lib/limitedJsonBody'
import {
  isObjectNotFoundError,
  isObjectStorageConfigured,
  marketFileUrl,
  presignGet,
  publishObject,
  putObject,
} from '@/lib/objectStorage'
import { prisma } from '@/lib/prisma'
import { checkIpSlidingWindowLimit, extractClientIp, hashIp } from '@/lib/services/aiPredictGuard'
import { containsBlockedSafetyTerm } from '@/lib/services/aiPredictSafety'
import {
  assertObjectStorageAvailable,
  collectMarketFileGarbage,
  createMarketSchemeItem,
  deleteUnlinkedMarketAsset,
  demoteUnlinkedMarketFile,
  demoteUnlinkedMarketPicture,
  parseStoredSchemeSummary,
  syncMarketItemFileLocation,
  validateAndCleanSchemeSource,
  withStorageKeyLock,
  withStorageKeysLock,
  type MarketSchemeSummary,
} from '@/lib/services/marketScheme'
import {
  MARKET_PICTURE_LINK_MAX_AGE_MS,
  MARKET_PICTURE_MAX_PER_THEME,
  toMarketPictureDto,
  type MarketPictureDto,
} from '@/lib/services/marketPictures'
import { consumeRateLimit } from '@/lib/sharedRateLimit'

export const MARKET_ITEM_LIMIT = 30
export const MARKET_LIST_DEFAULT_LIMIT = 24
export const MARKET_LIST_MAX_LIMIT = 24
export const MARKET_PUBLIC_READ_RATE_LIMIT = 120
export const MARKET_PUBLIC_READ_RATE_WINDOW_MS = 60 * 1000
export const MARKET_UPLOAD_RATE_LIMIT = 10
export const MARKET_UPLOAD_RATE_WINDOW_MS = 60 * 60 * 1000
export const MARKET_PATCH_RATE_LIMIT = 30
export const MARKET_PATCH_RATE_WINDOW_MS = 60 * 60 * 1000
export const MARKET_REPORT_RATE_LIMIT = 20
export const MARKET_REPORT_RATE_WINDOW_MS = 60 * 60 * 1000
export const MARKET_DOWNLOAD_RATE_LIMIT = 60
export const MARKET_DOWNLOAD_RATE_WINDOW_MS = 60 * 60 * 1000
export const MARKET_LIKE_RATE_LIMIT = 120
export const MARKET_LIKE_RATE_WINDOW_MS = 60 * 60 * 1000
export const MARKET_MAX_OPEN_REPORTS_PER_ITEM = 20
export const MARKET_UPLOAD_MAX_REQUEST_BYTES = 600 * 1024
export const MARKET_PATCH_MAX_REQUEST_BYTES = 16 * 1024
export const MARKET_REPORT_MAX_REQUEST_BYTES = 8 * 1024
export const MARKET_LIKE_MAX_REQUEST_BYTES = 4 * 1024
export const MARKET_ADMIN_ACTION_MAX_REQUEST_BYTES = 8 * 1024
export const MARKET_MARKS_MAX_ITEMS = 1000
export const MARKET_MAX_DOWNLOADS_PER_USER_ITEM = 5
export const MARKET_DOWNLOAD_PLATFORMS = ['windows', 'macos', 'linux', 'android', 'ios'] as const
export type MarketDownloadPlatform = (typeof MARKET_DOWNLOAD_PLATFORMS)[number]
export const MARKET_THEME_MAX_CONTENT_BYTES = 64 * 1024
export const MARKET_KEYBOARD_MAX_CONTENT_BYTES = 256 * 1024
export const MARKET_KEYBOARD_MAX_KEYS = 2000
export const MARKET_KEYBOARD_MAX_ROWS = 200
export const MARKET_KEYBOARD_MAX_VARIANTS = 8
export const MARKET_VARIANT_ID_MAX_CHARS = 32
export const MARKET_VARIANT_NAME_MIN_CHARS = 1
export const MARKET_VARIANT_NAME_MAX_CHARS = 20
export const MARKET_RECOMMENDED_SCHEMAS_MAX_ITEMS = 128
export const MARKET_RECOMMENDED_SCHEMA_MAX_BYTES = 64
export const MARKET_THEME_MAX_JSON_DEPTH = 8
export const MARKET_KEYBOARD_MAX_JSON_DEPTH = 12
export const MARKET_MAX_JSON_DEPTH: Readonly<Record<MarketItemKind, number>> = {
  theme: MARKET_THEME_MAX_JSON_DEPTH,
  keyboard: MARKET_KEYBOARD_MAX_JSON_DEPTH,
  scheme: 8,
}
export const MARKET_NAME_MIN_CHARS = 1
export const MARKET_NAME_MAX_CHARS = 64
export const MARKET_DESCRIPTION_MAX_CHARS = 200
export const MARKET_REPORT_DETAIL_MAX_CHARS = 200
export const MARKET_QUERY_MAX_CHARS = 64
export const MARKET_ADMIN_NOTE_MAX_CHARS = 500
export const MARKET_ADMIN_LIST_LIMIT = 100

export const MARKET_KNOWN_VERSIONS: Readonly<Record<MarketItemKind, number>> = {
  theme: 3,
  keyboard: 2,
  scheme: 1,
}

const VALID_KINDS = new Set<string>(['theme', 'keyboard', 'scheme'])
const VALID_NON_SCHEME_KINDS = new Set<string>(['theme', 'keyboard'])
const VALID_SORTS = new Set<string>(['newest', 'downloads', 'likes'])
const VALID_DOWNLOAD_PLATFORMS = new Set<string>(MARKET_DOWNLOAD_PLATFORMS)
const VALID_REPORT_REASONS = new Set<string>([
  'infringement',
  'sexual',
  'violence',
  'spam',
  'other',
])
const ALLOWED_UPLOAD_KEYS = new Set<string>(['kind', 'name', 'description', 'content'])
const ALLOWED_PATCH_KEYS = new Set<string>(['name', 'description'])
const ALLOWED_SCHEME_PATCH_KEYS = new Set<string>(['name', 'description', 'source'])
const ALLOWED_REPORT_KEYS = new Set<string>(['reason', 'detail'])
const ALLOWED_LIKE_KEYS = new Set<string>(['liked'])
const ALLOWED_ADMIN_ACTION_KEYS = new Set<string>(['action', 'note'])

// Top-level keys belonging exclusively to keyboards or themes, rejected on the other kind.
const KEYBOARD_ONLY_TOP_KEYS = new Set<string>([
  'rows',
  'asciiRows',
  'ascii_rows',
  'numberRows',
  'number_rows',
  'symbolRows',
  'symbol_rows',
  'layers',
  'pages',
  'keyboards',
  'keyboard',
  'keyGroups',
  'numberRow',
  'inheritsDefaultLayers',
  'toolbarButtons',
  'floating',
  'phrases',
  'keyboardId',
  'keyboardHash',
  'keyboardName',
  'keyboardVariant',
  'keyboardLastVariants',
  'variants',
])

const THEME_ONLY_TOP_KEYS = new Set<string>([
  'common',
  'pc',
  'mobile',
  'light',
  'dark',
  'night',
  'theme',
  'themeId',
  'themeHash',
])

const FORBIDDEN_OBJECT_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype'])

// Control characters (C0, DEL, C1, Unicode line/paragraph separators), bidi controls,
// and invisible/zero-width characters (U+00AD, U+200B..U+200D, U+2060, U+FEFF).
const CONTROL_AND_DIRECTION_PATTERN =
  /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g

const RESERVED_WINDOWS_SEGMENT_PATTERN = /^(?:con|prn|aux|nul|(?:com|lpt)[1-9])$/i
const THEME_ID_SEGMENT_PATTERN = /^[a-z0-9_-]+$/
const KEYBOARD_ID_SEGMENT_PATTERN = /^[A-Za-z0-9_-]+$/
const VARIANT_ID_PATTERN = /^[a-z0-9_-]{1,32}$/
const MAIN_VARIANT_ID = 'main'

const BUILTIN_BACKGROUND_ID_PATTERN = /^[a-z0-9-]{1,40}$/
const CUSTOM_BACKGROUND_ID_PATTERN = /^custom-[a-f0-9]{64}$/
const DATA_IMAGE_PATTERN = /data:\s*image/i

export type MarketSort = 'newest' | 'downloads' | 'likes'

export type MarketErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'own_item'
  | 'not_found'
  | 'invalid'
  | 'text_rejected'
  | 'too_large'
  | 'limit_reached'
  | 'picture_missing'
  | 'not_downloaded'
  | 'rate_limited'
  | 'timeout'
  | 'aborted'
  | 'unavailable'

export class MarketError extends Error {
  readonly status: number
  readonly code: MarketErrorCode
  readonly retryAfterSeconds?: number

  constructor(
    message: string,
    status: number,
    code: MarketErrorCode,
    retryAfterSeconds?: number,
  ) {
    super(message)
    this.name = 'MarketError'
    this.status = status
    this.code = code
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export interface MarketAuthor {
  id: string
  name: string
}

export interface PublicMarketItem {
  id: string
  kind: MarketItemKind
  name: string
  description: string
  author: MarketAuthor
  formatVersion: number
  contentHash: string
  contentBytes: number
  downloadCount: number
  likeCount: number
  publishedAt: string
  fileUrl?: string
  source?: string
  scheme?: MarketSchemeSummary
  pictures?: MarketPictureDto[]
}

export interface MarketStatsResult {
  downloadCount: number
  likeCount: number
  liked: boolean
}

export interface MarketMarkItem {
  id: string
  liked: boolean
}

export interface OwnMarketItem extends PublicMarketItem {
  status: MarketItemStatus
  note: string | null
}

export interface AdminMarketReportItem {
  id: number
  reason: MarketReportReason
  detail: string | null
  createAt: string
  handled: boolean
}

export interface AdminMarketItem extends OwnMarketItem {
  createAt: string
  openReportCount: number
  reports: AdminMarketReportItem[]
  downloadUrl?: string
}

export const MARKET_ITEM_META_SELECT = {
  id: true,
  userId: true,
  kind: true,
  name: true,
  description: true,
  source: true,
  schemeMeta: true,
  formatVersion: true,
  contentHash: true,
  contentBytes: true,
  downloadCount: true,
  likeCount: true,
  status: true,
  note: true,
  createAt: true,
  publishedAt: true,
  user: {
    select: {
      id: true,
      nickname: true,
    },
  },
  file: {
    select: {
      storageKey: true,
    },
  },
  pictures: {
    orderBy: [{ createAt: 'asc' }, { id: 'asc' }],
    select: {
      sha256: true,
      size: true,
      width: true,
      height: true,
      storageKey: true,
      previewKey: true,
    },
  },
} satisfies Prisma.MarketItemSelect

type SelectedMarketItem = Prisma.MarketItemGetPayload<{
  select: typeof MARKET_ITEM_META_SELECT
}>

const ADMIN_MARKET_ITEM_SELECT = {
  ...MARKET_ITEM_META_SELECT,
  reports: {
    where: { handled: false },
    orderBy: [{ createAt: 'desc' }, { id: 'desc' }],
    take: MARKET_MAX_OPEN_REPORTS_PER_ITEM,
    select: {
      id: true,
      reason: true,
      detail: true,
      createAt: true,
      handled: true,
    },
  },
  _count: {
    select: {
      reports: { where: { handled: false } },
    },
  },
} satisfies Prisma.MarketItemSelect

type SelectedAdminMarketItem = Prisma.MarketItemGetPayload<{
  select: typeof ADMIN_MARKET_ITEM_SELECT
}>

export function charLength(value: string): number {
  return [...value].length
}

export function cleanMarketText(raw: string): string {
  return raw.replace(CONTROL_AND_DIRECTION_PATTERN, '').trim()
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function isValidBackgroundImageId(value: string): boolean {
  if (value === '') return true
  if (value.startsWith('custom-')) {
    return CUSTOM_BACKGROUND_ID_PATTERN.test(value)
  }
  return BUILTIN_BACKGROUND_ID_PATTERN.test(value)
}

export function containsDataImage(value: string): boolean {
  return DATA_IMAGE_PATTERN.test(value)
}

function getMarketSecret(): string {
  return process.env.MARKET_AUTHOR_SECRET || process.env.JWT_SECRET || 'your-secret-key'
}

export function deriveAuthorId(userId: number): string {
  return createHmac('sha256', getMarketSecret())
    .update(`keytao-market-author:v1:${userId}`)
    .digest('base64url')
    .slice(0, 22)
}

export function parseMarketDownloadPlatform(
  raw: string | null | undefined,
): MarketDownloadPlatform | null {
  if (!raw) return null
  return VALID_DOWNLOAD_PLATFORMS.has(raw) ? (raw as MarketDownloadPlatform) : null
}

function getDownloadPlatformFromRequest(request: Request): MarketDownloadPlatform | null {
  try {
    return parseMarketDownloadPlatform(new URL(request.url).searchParams.get('platform'))
  } catch {
    return null
  }
}

export function deriveAnonymousDownloadActorKey(
  itemId: string,
  ip: string,
  platform?: MarketDownloadPlatform | null,
): string {
  const mac = createHmac('sha256', getMarketSecret())
    .update(`keytao-market-download:v1:${itemId}\0${ip}`)
    .digest('base64url')
  return platform ? `a:${mac}:${platform}` : `a:${mac}`
}

function allAnonymousDownloadActorKeys(itemId: string, ip: string): string[] {
  const base = deriveAnonymousDownloadActorKey(itemId, ip)
  return [base, ...MARKET_DOWNLOAD_PLATFORMS.map((platform) => `${base}:${platform}`)]
}

export function userDownloadActorKey(
  userId: number,
  platform?: MarketDownloadPlatform | null,
): string {
  return platform ? `u:${userId}:${platform}` : `u:${userId}`
}

export function formatAuthorName(nickname: string | null | undefined): string {
  const trimmed = nickname ? cleanMarketText(nickname) : ''
  return trimmed.length > 0 ? trimmed : '键友'
}

export function generateMarketItemId(): string {
  return randomBytes(12).toString('base64url')
}

function toPublicItem(row: SelectedMarketItem): PublicMarketItem {
  const item: PublicMarketItem = {
    id: row.id,
    kind: row.kind,
    name: row.name,
    description: row.description,
    author: {
      id: deriveAuthorId(row.user.id),
      name: formatAuthorName(row.user.nickname),
    },
    formatVersion: row.formatVersion,
    contentHash: row.contentHash,
    contentBytes: row.contentBytes,
    downloadCount: row.downloadCount,
    likeCount: row.likeCount,
    publishedAt: row.publishedAt.toISOString(),
  }
  if (row.status === 'PUBLISHED' && row.file?.storageKey) {
    item.fileUrl = marketFileUrl(row.file.storageKey)
  }
  if (row.kind === 'scheme') {
    if (row.source) {
      item.source = row.source
    }
    const scheme = parseStoredSchemeSummary(row.schemeMeta)
    if (scheme) {
      item.scheme = scheme
    }
  }
  if (row.kind === 'theme' && row.pictures && row.pictures.length > 0) {
    const includeUrls = row.status === 'PUBLISHED'
    item.pictures = row.pictures.map((pic) => toMarketPictureDto(pic, includeUrls))
  }
  return item
}

export function toOwnItem(row: SelectedMarketItem): OwnMarketItem {
  return {
    ...toPublicItem(row),
    status: row.status,
    note: row.note,
  }
}

function toAdminItem(row: SelectedAdminMarketItem): AdminMarketItem {
  const base = toOwnItem(row)
  let downloadUrl: string | undefined
  if (row.file?.storageKey) {
    if (row.status === 'PUBLISHED') {
      downloadUrl = marketFileUrl(row.file.storageKey)
    } else if (isObjectStorageConfigured()) {
      const ext = row.kind === 'scheme' ? 'zip' : 'json'
      downloadUrl = presignGet(row.file.storageKey, `${row.id}.${ext}`)
    }
  }
  return {
    ...base,
    createAt: row.createAt.toISOString(),
    openReportCount: row._count.reports,
    reports: row.reports.map((report) => ({
      id: report.id,
      reason: report.reason,
      detail: report.detail,
      createAt: report.createAt.toISOString(),
      handled: report.handled,
    })),
    ...(downloadUrl ? { downloadUrl } : {}),
  }
}

function maxContentBytesForKind(kind: MarketItemKind): number {
  return kind === 'theme' ? MARKET_THEME_MAX_CONTENT_BYTES : MARKET_KEYBOARD_MAX_CONTENT_BYTES
}

export function assertOnlyAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new MarketError('包含不支持的字段', 400, 'invalid')
    }
  }
}

export function assertJsonDepthWithinLimit(root: unknown, maxDepth: number): void {
  const stack: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 1 }]

  while (stack.length > 0) {
    const current = stack.pop()!
    if (current.depth > maxDepth) {
      throw new MarketError('JSON 嵌套层数超过限制', 400, 'invalid')
    }
    const { value, depth } = current
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const item = value[i]
        if (item !== null && typeof item === 'object') {
          stack.push({ value: item, depth: depth + 1 })
        }
      }
    } else if (value !== null && typeof value === 'object') {
      const record = value as Record<string, unknown>
      const seenNfcKeys = new Set<string>()
      for (const key of Object.keys(record)) {
        if (FORBIDDEN_OBJECT_KEYS.has(key)) {
          throw new MarketError('内容包含非法字段名', 400, 'invalid')
        }
        const nfcKey = key.normalize('NFC')
        if (seenNfcKeys.has(nfcKey)) {
          throw new MarketError('内容包含 NFC 归一化冲突的键名', 400, 'invalid')
        }
        seenNfcKeys.add(nfcKey)

        const prop = record[key]
        if (prop !== null && typeof prop === 'object') {
          stack.push({ value: prop, depth: depth + 1 })
        }
      }
    }
  }
}

/**
 * Iterative inspection of a parsed JSON object after depth/version/kind checks:
 * 1. Every `backgroundImage` is a string matching empty / short built-in / custom-<64 hex>
 * 2. No string value or key contains `data:image`
 * 3. Collects all strings (and keys) longer than 1 character for safety word check
 * 4. Collects every distinct `custom-<64 hex>` picture id appearing anywhere in the document
 */
function inspectParsedContent(
  root: Record<string, unknown>,
): { contentStrings: string[]; customPictureIds: string[] } {
  const contentStrings: string[] = []
  const customPictureIdSet = new Set<string>()
  const stack: unknown[] = [root]

  while (stack.length > 0) {
    const value = stack.pop()!
    if (Array.isArray(value)) {
      const nested: unknown[] = []
      for (let i = 0; i < value.length; i++) {
        const item = value[i]
        if (typeof item === 'string') {
          if (containsDataImage(item)) {
            throw new MarketError('不允许包含图片数据', 400, 'invalid')
          }
          if (CUSTOM_BACKGROUND_ID_PATTERN.test(item)) {
            customPictureIdSet.add(item)
          }
          if (charLength(item) > 1) {
            contentStrings.push(item)
          }
        } else if (item !== null && typeof item === 'object') {
          nested.push(item)
        }
      }
      for (let i = nested.length - 1; i >= 0; i--) {
        stack.push(nested[i])
      }
      continue
    }

    if (value !== null && typeof value === 'object') {
      const record = value as Record<string, unknown>
      const keys = Object.keys(record)
      const nested: unknown[] = []
      for (const key of keys) {
        if (FORBIDDEN_OBJECT_KEYS.has(key)) {
          throw new MarketError('内容包含非法字段名', 400, 'invalid')
        }
        if (containsDataImage(key)) {
          throw new MarketError('不允许包含图片数据', 400, 'invalid')
        }
        if (charLength(key) > 1) {
          contentStrings.push(key)
        }

        const prop = record[key]
        if (key === 'backgroundImage') {
          if (typeof prop !== 'string' || !isValidBackgroundImageId(prop)) {
            throw new MarketError('背景图标识格式无效', 400, 'invalid')
          }
        }

        if (typeof prop === 'string') {
          if (containsDataImage(prop)) {
            throw new MarketError('不允许包含图片数据', 400, 'invalid')
          }
          if (CUSTOM_BACKGROUND_ID_PATTERN.test(prop)) {
            customPictureIdSet.add(prop)
          }
          if (charLength(prop) > 1) {
            contentStrings.push(prop)
          }
        } else if (prop !== null && typeof prop === 'object') {
          nested.push(prop)
        }
      }
      for (let i = nested.length - 1; i >= 0; i--) {
        stack.push(nested[i])
      }
    }
  }

  return { contentStrings, customPictureIds: [...customPictureIdSet] }
}

function validateMetaId(kind: MarketItemKind, id: unknown): void {
  if (typeof id !== 'string') {
    throw new MarketError('缺少有效的 meta.id', 400, 'invalid')
  }
  const minLen = kind === 'theme' ? 3 : 1
  if (id.length < minLen || id.length > 64) {
    throw new MarketError('meta.id 长度无效', 400, 'invalid')
  }
  if (kind === 'theme' && !/^[a-z0-9]/.test(id)) {
    throw new MarketError('主题 meta.id 格式无效', 400, 'invalid')
  }
  const segments = id.split('.')
  const segmentPattern = kind === 'theme' ? THEME_ID_SEGMENT_PATTERN : KEYBOARD_ID_SEGMENT_PATTERN
  for (const segment of segments) {
    if (!segment || !segmentPattern.test(segment) || RESERVED_WINDOWS_SEGMENT_PATTERN.test(segment)) {
      throw new MarketError('meta.id 格式无效或包含保留名称', 400, 'invalid')
    }
  }
}

interface KeyboardLayoutCounters {
  rows: number
  keys: number
}

const OPTIONAL_ROW_MATRIX_KEYS = [
  'asciiRows',
  'ascii_rows',
  'numberRows',
  'number_rows',
  'symbolRows',
  'symbol_rows',
] as const

const LAYER_MAP_KEYS = ['layers', 'pages', 'keyboards'] as const

function validateVariantName(raw: unknown, label: string): void {
  if (typeof raw !== 'string') {
    throw new MarketError(`${label}必须是字符串`, 400, 'invalid')
  }
  const cleaned = cleanMarketText(raw)
  const len = charLength(cleaned)
  if (len < MARKET_VARIANT_NAME_MIN_CHARS || len > MARKET_VARIANT_NAME_MAX_CHARS) {
    throw new MarketError(
      `${label}长度须为 ${MARKET_VARIANT_NAME_MIN_CHARS}–${MARKET_VARIANT_NAME_MAX_CHARS} 个字符`,
      400,
      'invalid',
    )
  }
}

function validateVariantId(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new MarketError('键盘变体缺少字符串 id', 400, 'invalid')
  }
  if (raw === MAIN_VARIANT_ID || !VARIANT_ID_PATTERN.test(raw)) {
    throw new MarketError('键盘变体 id 格式无效', 400, 'invalid')
  }
  return raw
}

function validateRecommendedSchemas(raw: unknown, label: string): void {
  if (!Array.isArray(raw)) {
    throw new MarketError(`${label}必须是数组`, 400, 'invalid')
  }
  if (raw.length > MARKET_RECOMMENDED_SCHEMAS_MAX_ITEMS) {
    throw new MarketError(
      `${label}数量不能超过 ${MARKET_RECOMMENDED_SCHEMAS_MAX_ITEMS} 个`,
      400,
      'invalid',
    )
  }
  for (const entry of raw) {
    if (typeof entry !== 'string') {
      throw new MarketError(`${label}仅支持字符串`, 400, 'invalid')
    }
    const trimmed = entry.trim()
    if (
      trimmed.length === 0 ||
      Buffer.byteLength(trimmed, 'utf8') > MARKET_RECOMMENDED_SCHEMA_MAX_BYTES
    ) {
      throw new MarketError(`${label}包含无效的方案 ID`, 400, 'invalid')
    }
  }
}

function validateKeyboardKeyGroups(
  raw: unknown,
  allowNullRemoval: boolean,
  label: string,
): void {
  if (!isPlainObject(raw)) {
    throw new MarketError(`${label}必须是对象`, 400, 'invalid')
  }
  for (const groupVal of Object.values(raw)) {
    if (allowNullRemoval && groupVal === null) {
      continue
    }
    if (!isPlainObject(groupVal)) {
      throw new MarketError(`${label}条目必须是对象`, 400, 'invalid')
    }
  }
}

function validateKeyboardRowsMatrix(
  matrix: unknown,
  requireNonEmptyMatrix: boolean,
  counters: KeyboardLayoutCounters,
): void {
  if (!Array.isArray(matrix)) {
    throw new MarketError('键盘按键行格式无效', 400, 'invalid')
  }
  if (requireNonEmptyMatrix && matrix.length === 0) {
    throw new MarketError('键盘配置缺少有效的按键行', 400, 'invalid')
  }
  for (const row of matrix) {
    counters.rows += 1
    if (counters.rows > MARKET_KEYBOARD_MAX_ROWS) {
      throw new MarketError(`键盘按键总行数不能超过 ${MARKET_KEYBOARD_MAX_ROWS} 行`, 400, 'invalid')
    }
    if (!Array.isArray(row) || row.length === 0) {
      throw new MarketError('键盘按键行必须是非空按键列表', 400, 'invalid')
    }
    for (const key of row) {
      if (!isPlainObject(key) || typeof key.label !== 'string') {
        throw new MarketError('键盘按键必须是包含 label 的对象', 400, 'invalid')
      }
      counters.keys += 1
      if (counters.keys > MARKET_KEYBOARD_MAX_KEYS) {
        throw new MarketError(`键盘按键总数不能超过 ${MARKET_KEYBOARD_MAX_KEYS} 个`, 400, 'invalid')
      }
    }
  }
}

function validateKeyboardLayersMap(
  raw: unknown,
  allowNullRemoval: boolean,
  counters: KeyboardLayoutCounters,
): void {
  if (!isPlainObject(raw)) {
    throw new MarketError('键盘 layers 必须是对象', 400, 'invalid')
  }
  for (const [layerName, layerVal] of Object.entries(raw)) {
    if (layerName.trim().length === 0) {
      throw new MarketError('键盘 layers 名称不能为空', 400, 'invalid')
    }
    if (allowNullRemoval && layerVal === null) {
      continue
    }
    const layerRows = isPlainObject(layerVal) ? layerVal.rows : layerVal
    validateKeyboardRowsMatrix(layerRows, false, counters)
  }
}

function validateKeyboardRowsAndLayers(
  obj: Record<string, unknown>,
  requireRows: boolean,
  allowNullRemoval: boolean,
  counters: KeyboardLayoutCounters,
): void {
  if (obj.rows !== undefined && obj.rows !== null) {
    validateKeyboardRowsMatrix(obj.rows, true, counters)
  } else if (requireRows) {
    throw new MarketError('键盘配置缺少有效的按键行', 400, 'invalid')
  }

  for (const optionalKey of OPTIONAL_ROW_MATRIX_KEYS) {
    const fieldVal = obj[optionalKey]
    if (fieldVal !== undefined && fieldVal !== null) {
      validateKeyboardRowsMatrix(fieldVal, false, counters)
    }
  }

  for (const layerKey of LAYER_MAP_KEYS) {
    const layersVal = obj[layerKey]
    if (layersVal !== undefined && layersVal !== null) {
      validateKeyboardLayersMap(layersVal, allowNullRemoval, counters)
    }
  }
}

function validateKeyboardVariants(
  rawVariants: unknown,
  counters: KeyboardLayoutCounters,
): void {
  if (!Array.isArray(rawVariants)) {
    throw new MarketError('键盘 variants 必须是数组', 400, 'invalid')
  }
  if (rawVariants.length > MARKET_KEYBOARD_MAX_VARIANTS) {
    throw new MarketError(`键盘变体数量不能超过 ${MARKET_KEYBOARD_MAX_VARIANTS} 个`, 400, 'invalid')
  }

  const seenIds = new Set<string>()
  for (const variant of rawVariants) {
    if (!isPlainObject(variant)) {
      throw new MarketError('键盘变体必须是对象', 400, 'invalid')
    }
    const variantId = validateVariantId(variant.id)
    if (seenIds.has(variantId)) {
      throw new MarketError('键盘变体 id 重复', 400, 'invalid')
    }
    seenIds.add(variantId)

    validateVariantName(variant.name, '变体名称')

    if (variant.recommendedSchemas !== undefined && variant.recommendedSchemas !== null) {
      validateRecommendedSchemas(variant.recommendedSchemas, '变体 recommendedSchemas')
    }
    if (variant.keyGroups !== undefined && variant.keyGroups !== null) {
      validateKeyboardKeyGroups(variant.keyGroups, true, '变体 keyGroups')
    }
    // Only a variant may remove an inherited layer.
    validateKeyboardRowsAndLayers(variant, false, true, counters)
  }
}

function validateKindSpecificTopLevel(kind: MarketItemKind, parsed: Record<string, unknown>): void {
  const expectedVersion = MARKET_KNOWN_VERSIONS[kind]
  if (parsed.version !== expectedVersion) {
    throw new MarketError('不支持的格式版本', 400, 'invalid')
  }

  if (parsed.kind !== undefined && parsed.kind !== kind) {
    throw new MarketError('内容类型与声明不一致', 400, 'invalid')
  }

  if (!isPlainObject(parsed.meta)) {
    throw new MarketError('缺少有效的 meta 对象', 400, 'invalid')
  }
  validateMetaId(kind, parsed.meta.id)

  const forbiddenTopKeys = kind === 'theme' ? KEYBOARD_ONLY_TOP_KEYS : THEME_ONLY_TOP_KEYS
  for (const key of Object.keys(parsed)) {
    if (forbiddenTopKeys.has(key)) {
      throw new MarketError('内容包含不匹配类型的顶层字段', 400, 'invalid')
    }
  }

  if (kind === 'keyboard') {
    if (parsed.meta.variantName !== undefined && parsed.meta.variantName !== null) {
      validateVariantName(parsed.meta.variantName, '主变体名称')
    }
    if (parsed.meta.recommendedSchemas !== undefined && parsed.meta.recommendedSchemas !== null) {
      validateRecommendedSchemas(parsed.meta.recommendedSchemas, 'meta.recommendedSchemas')
    }
    if (parsed.recommendedSchemas !== undefined && parsed.recommendedSchemas !== null) {
      validateRecommendedSchemas(parsed.recommendedSchemas, 'recommendedSchemas')
    }
    if (parsed.keyGroups !== undefined && parsed.keyGroups !== null) {
      validateKeyboardKeyGroups(parsed.keyGroups, false, 'keyGroups')
    }

    const counters: KeyboardLayoutCounters = { rows: 0, keys: 0 }
    // Keyboards of App 3.0.4 can take all their rows from the default layout.
    validateKeyboardRowsAndLayers(parsed, parsed.inheritsDefaultLayers !== true, false, counters)

    if (parsed.variants !== undefined && parsed.variants !== null) {
      validateKeyboardVariants(parsed.variants, counters)
    }
  }
}

export function validateAndCleanName(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new MarketError('名称必须是字符串', 400, 'invalid')
  }
  const cleaned = cleanMarketText(raw)
  const len = charLength(cleaned)
  if (len < MARKET_NAME_MIN_CHARS || len > MARKET_NAME_MAX_CHARS) {
    throw new MarketError(`名称长度须为 ${MARKET_NAME_MIN_CHARS}–${MARKET_NAME_MAX_CHARS} 个字符`, 400, 'invalid')
  }
  if (containsDataImage(cleaned)) {
    throw new MarketError('不允许包含图片数据', 400, 'invalid')
  }
  return cleaned
}

export function validateAndCleanDescription(raw: unknown): string {
  if (raw === undefined) return ''
  if (typeof raw !== 'string') {
    throw new MarketError('介绍必须是字符串', 400, 'invalid')
  }
  const cleaned = cleanMarketText(raw)
  if (charLength(cleaned) > MARKET_DESCRIPTION_MAX_CHARS) {
    throw new MarketError(`介绍长度不能超过 ${MARKET_DESCRIPTION_MAX_CHARS} 个字符`, 400, 'invalid')
  }
  if (containsDataImage(cleaned)) {
    throw new MarketError('不允许包含图片数据', 400, 'invalid')
  }
  return cleaned
}

function assertCleanWords(name: string, description: string, contentStrings: readonly string[]): void {
  if (containsBlockedSafetyTerm(name)) {
    throw new MarketError('名称包含不合规内容，请修改后重试', 422, 'text_rejected')
  }
  if (description.length > 0 && containsBlockedSafetyTerm(description)) {
    throw new MarketError('介绍包含不合规内容，请修改后重试', 422, 'text_rejected')
  }
  for (const text of contentStrings) {
    if (containsBlockedSafetyTerm(text)) {
      throw new MarketError('内容包含不合规文本，请修改后重试', 422, 'text_rejected')
    }
  }
}

function writeMetadataIntoContent(
  kind: MarketItemKind,
  parsed: Record<string, unknown>,
  name: string,
  description: string,
): { content: string; contentHash: string; contentBytes: number } {
  const next: Record<string, unknown> = { ...parsed }
  const existingMeta = isPlainObject(next.meta) ? { ...next.meta } : {}
  existingMeta.name = name
  if (description.length > 0) {
    existingMeta.description = description
  } else {
    delete existingMeta.description
  }
  next.meta = existingMeta

  if (kind === 'keyboard') {
    delete next.keyboardId
    delete next.keyboardHash
    delete next.keyboardName
    delete next.keyboardVariant
    delete next.keyboardLastVariants
  }

  const content = JSON.stringify(next)
  const contentBytes = Buffer.byteLength(content, 'utf8')
  const maxBytes = maxContentBytesForKind(kind)
  if (contentBytes > maxBytes) {
    throw new MarketError('内容超过大小限制', 413, 'too_large')
  }
  const contentHash = createHash('sha256').update(content, 'utf8').digest('hex')
  return { content, contentHash, contentBytes }
}

export interface ValidatedMarketUpload {
  kind: MarketItemKind
  name: string
  description: string
  formatVersion: number
  content: string
  contentHash: string
  contentBytes: number
  pictureIds: string[]
}

/**
 * Pure validation & normalization for POST /api/market/items after login, rate limit,
 * and bounded request-body reading.
 */
export function validateAndNormalizeMarketUpload(rawBody: unknown): ValidatedMarketUpload {
  if (!isPlainObject(rawBody)) {
    throw new MarketError('请求格式错误', 400, 'invalid')
  }
  assertOnlyAllowedKeys(rawBody, ALLOWED_UPLOAD_KEYS)

  const rawKind = rawBody.kind
  if (typeof rawKind !== 'string' || !VALID_NON_SCHEME_KINDS.has(rawKind)) {
    throw new MarketError('类型必须是 theme、keyboard 或 scheme', 400, 'invalid')
  }
  const kind = rawKind as MarketItemKind

  const rawContent = rawBody.content
  if (typeof rawContent !== 'string') {
    throw new MarketError('content 必须是 JSON 文本', 400, 'invalid')
  }

  const maxBytes = maxContentBytesForKind(kind)
  if (Buffer.byteLength(rawContent, 'utf8') > maxBytes) {
    throw new MarketError('内容超过大小限制', 413, 'too_large')
  }

  let parsedUnknown: unknown
  try {
    parsedUnknown = JSON.parse(rawContent)
  } catch {
    throw new MarketError('内容不是有效的 JSON', 400, 'invalid')
  }

  // 4. JSON depth (<= 8 for themes, <= 12 for keyboards)
  assertJsonDepthWithinLimit(parsedUnknown, MARKET_MAX_JSON_DEPTH[kind])

  // 5 & 6. Plain object with known version for its kind, no other top-level kind
  if (!isPlainObject(parsedUnknown)) {
    throw new MarketError('内容根节点必须是 JSON 对象', 400, 'invalid')
  }
  validateKindSpecificTopLevel(kind, parsedUnknown)

  // 7. backgroundImage, custom picture ids & no data:image
  const { contentStrings, customPictureIds } = inspectParsedContent(parsedUnknown)
  if (kind === 'keyboard' && customPictureIds.length > 0) {
    throw new MarketError('键盘不支持自定义背景图片', 400, 'invalid')
  }
  if (kind === 'theme' && customPictureIds.length > MARKET_PICTURE_MAX_PER_THEME) {
    throw new MarketError(
      `每个主题最多包含 ${MARKET_PICTURE_MAX_PER_THEME} 张自定义图片`,
      400,
      'invalid',
    )
  }

  // 8. Name & description cleaning and character-length checks
  const name = validateAndCleanName(rawBody.name)
  const description = validateAndCleanDescription(rawBody.description)

  // 9. Word safety check across name, description, and every content string > 1 char
  assertCleanWords(name, description, contentStrings)

  // 10. Inject normalized name & description into content and compute hash of stored text
  const { content, contentHash, contentBytes } = writeMetadataIntoContent(
    kind,
    parsedUnknown,
    name,
    description,
  )

  return {
    kind,
    name,
    description,
    formatVersion: MARKET_KNOWN_VERSIONS[kind],
    content,
    contentHash,
    contentBytes,
    pictureIds: customPictureIds,
  }
}

export function validateAndApplyMarketPatch(
  existing: { kind: MarketItemKind; name: string; description: string; content: string },
  rawBody: unknown,
): { name: string; description: string; content: string; contentHash: string; contentBytes: number } {
  if (!isPlainObject(rawBody)) {
    throw new MarketError('请求格式错误', 400, 'invalid')
  }
  assertOnlyAllowedKeys(rawBody, ALLOWED_PATCH_KEYS)

  const hasName = Object.prototype.hasOwnProperty.call(rawBody, 'name') && rawBody.name !== undefined
  const hasDescription =
    Object.prototype.hasOwnProperty.call(rawBody, 'description') && rawBody.description !== undefined
  if (!hasName && !hasDescription) {
    throw new MarketError('至少需要修改名称或介绍', 400, 'invalid')
  }

  const name = hasName ? validateAndCleanName(rawBody.name) : existing.name
  const description = hasDescription ? validateAndCleanDescription(rawBody.description) : existing.description

  let parsedUnknown: unknown
  try {
    parsedUnknown = JSON.parse(existing.content)
  } catch {
    throw new MarketError('已存储的内容无法解析', 503, 'unavailable')
  }
  if (!isPlainObject(parsedUnknown)) {
    throw new MarketError('已存储的内容格式无效', 503, 'unavailable')
  }

  const { content, contentHash, contentBytes } = writeMetadataIntoContent(
    existing.kind,
    parsedUnknown,
    name,
    description,
  )

  const updatedParsed = JSON.parse(content) as Record<string, unknown>
  const { contentStrings } = inspectParsedContent(updatedParsed)
  assertCleanWords(name, description, contentStrings)

  return { name, description, content, contentHash, contentBytes }
}

const MAX_POSTGRES_INT32 = 2_147_483_647

export type DecodedMarketCursor =
  | { sort: 'newest'; publishedAt: Date; id: string }
  | { sort: 'downloads' | 'likes'; value: number; publishedAt: Date; id: string }

export function parseMarketSort(raw: string | null): MarketSort {
  if (raw === null || raw === '') return 'newest'
  if (!VALID_SORTS.has(raw)) {
    throw new MarketError('排序方式无效', 400, 'invalid')
  }
  return raw as MarketSort
}

export function encodeMarketCursor(
  publishedAt: Date,
  id: string,
  sort: MarketSort = 'newest',
  value?: number,
): string {
  if (sort === 'newest') {
    return Buffer.from(
      JSON.stringify({ s: 'newest', p: publishedAt.toISOString(), i: id }),
      'utf8',
    ).toString('base64url')
  }
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_POSTGRES_INT32
  ) {
    throw new MarketError('分页游标无效', 400, 'invalid')
  }
  return Buffer.from(
    JSON.stringify({ s: sort, v: value, p: publishedAt.toISOString(), i: id }),
    'utf8',
  ).toString('base64url')
}

export const ITEM_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

function assertItemId(id: string): void {
  if (!ITEM_ID_PATTERN.test(id)) {
    throw new MarketError('条目不存在', 404, 'not_found')
  }
}

export function decodeMarketCursor(
  cursor: string,
  expectedSort: MarketSort = 'newest',
): DecodedMarketCursor {
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!isPlainObject(parsed)) {
      throw new Error('invalid')
    }
    const keys = Object.keys(parsed)
    const p = parsed.p
    const i = parsed.i
    if (typeof p !== 'string' || typeof i !== 'string' || !ITEM_ID_PATTERN.test(i)) {
      throw new Error('invalid')
    }
    const date = new Date(p)
    // Years before 1970 or beyond four digits are never ours; PostgreSQL refuses some of them.
    if (!/^\d{4}-/.test(p) || !(date.getTime() >= 0) || date.toISOString() !== p) {
      throw new Error('invalid')
    }

    const s = parsed.s
    if (s === undefined) {
      // Legacy cursor (before sort was added) remains valid only for `newest`.
      if (keys.length !== 2 || expectedSort !== 'newest') {
        throw new Error('invalid')
      }
      return { sort: 'newest', publishedAt: date, id: i }
    }

    if (s === 'newest') {
      if (keys.length !== 3 || expectedSort !== 'newest') {
        throw new Error('invalid')
      }
      return { sort: 'newest', publishedAt: date, id: i }
    }

    if (s === 'downloads' || s === 'likes') {
      const v = parsed.v
      if (
        keys.length !== 4 ||
        expectedSort !== s ||
        typeof v !== 'number' ||
        !Number.isSafeInteger(v) ||
        v < 0 ||
        v > MAX_POSTGRES_INT32
      ) {
        throw new Error('invalid')
      }
      return { sort: s, value: v, publishedAt: date, id: i }
    }

    throw new Error('invalid')
  } catch {
    throw new MarketError('分页游标无效', 400, 'invalid')
  }
}

export function marketJson(
  data: unknown,
  options: {
    status?: number
    cacheControl?: string
    headers?: Record<string, string>
  } = {},
): NextResponse {
  return NextResponse.json(data, {
    status: options.status ?? 200,
    headers: {
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': options.cacheControl ?? 'private, no-store',
      ...(options.headers ?? {}),
    },
  })
}

export function marketErrorResponse(error: unknown): NextResponse {
  if (error instanceof MarketError) {
    return marketJson(
      { error: error.message, code: error.code },
      {
        status: error.status,
        cacheControl: 'private, no-store',
        headers:
          error.retryAfterSeconds !== undefined
            ? { 'Retry-After': String(error.retryAfterSeconds) }
            : undefined,
      },
    )
  }
  if (error instanceof RequestBodyTimeoutError) {
    return marketJson(
      { error: error.message || '上传超时，请重试', code: 'timeout' },
      { status: 408, cacheControl: 'private, no-store' },
    )
  }
  if (error instanceof RequestBodyTooLargeError) {
    return marketJson(
      { error: '请求体过大', code: 'too_large' },
      { status: 413, cacheControl: 'private, no-store' },
    )
  }
  if (error instanceof InvalidJsonBodyError) {
    return marketJson(
      { error: '请求格式错误', code: 'invalid' },
      { status: 400, cacheControl: 'private, no-store' },
    )
  }
  if (error instanceof AuthInfrastructureError) {
    return marketJson(
      { error: '认证服务暂不可用', code: 'unavailable' },
      { status: 503, cacheControl: 'private, no-store' },
    )
  }
  console.error('[market] unexpected error:', error)
  return marketJson(
    { error: '服务暂不可用', code: 'unavailable' },
    { status: 503, cacheControl: 'private, no-store' },
  )
}

export async function handleMarketRoute(action: () => Promise<Response>): Promise<Response> {
  try {
    return await action()
  } catch (error) {
    return marketErrorResponse(error)
  }
}

export async function requireMarketSession(): Promise<{ id: number }> {
  const session = await getSession()
  if (!session) {
    throw new MarketError('请先登录', 401, 'unauthorized')
  }
  return { id: session.id }
}

async function getOptionalSessionId(request: Request): Promise<number | null> {
  if (!request.headers.get('authorization')?.startsWith('Bearer ')) {
    return null
  }
  const session = await getSession()
  return session?.id ?? null
}

async function canReadHiddenItem(ownerId: number, request: Request): Promise<boolean> {
  const viewerId = await getOptionalSessionId(request)
  if (viewerId === null) return false
  if (viewerId === ownerId) return true
  return await checkIsAdmin(viewerId)
}

export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&')
}

function enforcePublicMarketReadRateLimit(request: Request): void {
  const ip = extractClientIp(request)
  const guard = checkIpSlidingWindowLimit('market:read', ip, {
    max: MARKET_PUBLIC_READ_RATE_LIMIT,
    windowMs: MARKET_PUBLIC_READ_RATE_WINDOW_MS,
  })
  if (!guard.allowed) {
    throw new MarketError('请求过于频繁，请稍后再试', 429, 'rate_limited', guard.retryAfterSec)
  }
}

export async function listPublicMarketItems(
  searchParams: URLSearchParams,
  request: Request,
): Promise<{
  items: PublicMarketItem[]
  nextCursor: string | null
}> {
  enforcePublicMarketReadRateLimit(request)

  const rawKind = searchParams.get('kind')
  let kind: MarketItemKind | undefined
  if (rawKind !== null && rawKind !== '') {
    if (!VALID_KINDS.has(rawKind)) {
      throw new MarketError('类型必须是 theme、keyboard 或 scheme', 400, 'invalid')
    }
    kind = rawKind as MarketItemKind
  }

  const rawQuery = searchParams.get('q')
  let query: string | undefined
  if (rawQuery !== null) {
    const cleaned = cleanMarketText(rawQuery)
    if (charLength(cleaned) > MARKET_QUERY_MAX_CHARS) {
      throw new MarketError(`搜索词不能超过 ${MARKET_QUERY_MAX_CHARS} 个字符`, 400, 'invalid')
    }
    if (cleaned.length > 0) {
      query = cleaned
    }
  }

  const rawLimit = searchParams.get('limit')
  let limit = MARKET_LIST_DEFAULT_LIMIT
  if (rawLimit !== null && rawLimit !== '') {
    if (!/^\d+$/.test(rawLimit)) {
      throw new MarketError('limit 参数无效', 400, 'invalid')
    }
    const parsedLimit = Number.parseInt(rawLimit, 10)
    if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1) {
      throw new MarketError('limit 参数无效', 400, 'invalid')
    }
    limit = Math.min(parsedLimit, MARKET_LIST_MAX_LIMIT)
  }

  const sort = parseMarketSort(searchParams.get('sort'))

  const rawCursor = searchParams.get('cursor')
  const cursor = rawCursor && rawCursor.length > 0 ? decodeMarketCursor(rawCursor, sort) : null

  let cursorWhere: Prisma.MarketItemWhereInput = {}
  if (cursor) {
    if (cursor.sort === 'newest') {
      cursorWhere = {
        OR: [
          { publishedAt: { lt: cursor.publishedAt } },
          { publishedAt: cursor.publishedAt, id: { lt: cursor.id } },
        ],
      }
    } else if (cursor.sort === 'downloads') {
      cursorWhere = {
        OR: [
          { downloadCount: { lt: cursor.value } },
          { downloadCount: cursor.value, publishedAt: { lt: cursor.publishedAt } },
          {
            downloadCount: cursor.value,
            publishedAt: cursor.publishedAt,
            id: { lt: cursor.id },
          },
        ],
      }
    } else {
      cursorWhere = {
        OR: [
          { likeCount: { lt: cursor.value } },
          { likeCount: cursor.value, publishedAt: { lt: cursor.publishedAt } },
          {
            likeCount: cursor.value,
            publishedAt: cursor.publishedAt,
            id: { lt: cursor.id },
          },
        ],
      }
    }
  }

  // ponytail: Tested fine (~7 ms) up to ~20,000 rows; above that, switch cursor paging to raw SQL row-value comparison.
  // Released Apps do not understand `scheme` and would fail to parse the list, so omit schemes when kind is unspecified.
  const where: Prisma.MarketItemWhereInput = {
    status: 'PUBLISHED',
    kind: kind ?? { in: ['theme', 'keyboard'] },
    ...(query ? { name: { contains: escapeLikePattern(query), mode: 'insensitive' } } : {}),
    ...cursorWhere,
  }

  const orderBy: Prisma.MarketItemOrderByWithRelationInput[] =
    sort === 'downloads'
      ? [{ downloadCount: 'desc' }, { publishedAt: 'desc' }, { id: 'desc' }]
      : sort === 'likes'
        ? [{ likeCount: 'desc' }, { publishedAt: 'desc' }, { id: 'desc' }]
        : [{ publishedAt: 'desc' }, { id: 'desc' }]

  const rows = await prisma.marketItem.findMany({
    where,
    orderBy,
    take: limit + 1,
    select: MARKET_ITEM_META_SELECT,
  })

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const last = page[page.length - 1]
  const nextCursor =
    hasMore && last
      ? sort === 'downloads'
        ? encodeMarketCursor(last.publishedAt, last.id, 'downloads', last.downloadCount)
        : sort === 'likes'
          ? encodeMarketCursor(last.publishedAt, last.id, 'likes', last.likeCount)
          : encodeMarketCursor(last.publishedAt, last.id, 'newest')
      : null

  return {
    items: page.map(toPublicItem),
    nextCursor,
  }
}

async function syncLinkedItemsForPictures(
  pictures: readonly { id: string }[],
): Promise<void> {
  if (pictures.length === 0) return
  const rows = await prisma.marketPicture.findMany({
    where: { id: { in: pictures.map((p) => p.id) }, itemId: { not: null } },
    select: { id: true, itemId: true },
  })
  const itemIds = new Set<string>()
  for (const row of rows) {
    if (row.itemId) itemIds.add(row.itemId)
  }
  if (itemIds.size === 0) return
  // Ensure inPublic=true before syncing so GC R1 converges any HIDDEN item if sync fails transiently.
  await prisma.marketPicture
    .updateMany({
      where: { id: { in: rows.map((r) => r.id) }, itemId: { not: null } },
      data: { inPublic: true },
    })
    .catch(() => {})
  for (const linkedItemId of itemIds) {
    await syncMarketItemFileLocation(linkedItemId).catch((syncErr) => {
      console.error('[market] post-publish picture sync failed for item:', linkedItemId, syncErr)
    })
  }
}

export async function createMarketItem(request: Request): Promise<{
  item: OwnMarketItem
  created: boolean
}> {
  // 1. Login
  const session = await requireMarketSession()

  // 2. Object storage must be configured before accepting any share
  assertObjectStorageAvailable()

  // 3. Rate limit
  const rate = await consumeRateLimit(`market:upload:user:${session.id}`, {
    limit: MARKET_UPLOAD_RATE_LIMIT,
    windowMs: MARKET_UPLOAD_RATE_WINDOW_MS,
  })
  if (!rate.allowed) {
    const retryAfterSeconds = Math.max(1, Math.ceil(rate.retryAfterMs / 1000))
    throw new MarketError('上传过于频繁，请稍后再试', 429, 'rate_limited', retryAfterSeconds)
  }

  // 4. Read body with streaming size limit (not only Content-Length)
  const rawBody = await readLimitedJson(request, MARKET_UPLOAD_MAX_REQUEST_BYTES)

  // 5. Scheme uploads use a pre-uploaded ZIP package + information JSON
  if (isPlainObject(rawBody) && rawBody.kind === 'scheme') {
    return await createMarketSchemeItem(session.id, rawBody)
  }

  // 6. Validate theme/keyboard content, metadata, words, inject meta.name/description, hash
  const validated = validateAndNormalizeMarketUpload(rawBody)

  // Fast-path idempotent retry: avoid creating an extra object if the item already exists.
  const existingBeforeUpload = await prisma.marketItem.findUnique({
    where: {
      userId_kind_contentHash: {
        userId: session.id,
        kind: validated.kind,
        contentHash: validated.contentHash,
      },
    },
    select: MARKET_ITEM_META_SELECT,
  })
  if (existingBeforeUpload) {
    await collectMarketFileGarbage()
    return { item: toOwnItem(existingBeforeUpload), created: false }
  }

  // Pre-check item limit before creating a file row or touching object storage (M5).
  const preCount = await prisma.marketItem.count({
    where: { userId: session.id, status: 'PUBLISHED' },
  })
  if (preCount >= MARKET_ITEM_LIMIT) {
    throw new MarketError(`每位用户最多分享 ${MARKET_ITEM_LIMIT} 个条目`, 409, 'limit_reached')
  }

  // Resolve unused pictures belonging to this user for themes carrying custom pictures.
  interface ResolvedPictureRow {
    id: string
    sha256: string
    storageKey: string
    previewKey: string
  }
  const resolvedPictures: ResolvedPictureRow[] = []
  if (validated.pictureIds.length > 0) {
    const requiredSha256s = validated.pictureIds.map((id) => id.slice('custom-'.length))
    const candidatePictures = await prisma.$queryRaw<ResolvedPictureRow[]>`
      SELECT id, sha256, "storageKey", "previewKey"
      FROM "market_pictures"
      WHERE "userId" = ${session.id}
        AND "itemId" IS NULL
        AND sha256 IN (${Prisma.join(requiredSha256s)})
        AND "createAt" > (clock_timestamp() AT TIME ZONE 'UTC') - (${MARKET_PICTURE_LINK_MAX_AGE_MS} * INTERVAL '1 millisecond')
      ORDER BY "createAt" DESC, id DESC
    `
    const bySha = new Map<string, ResolvedPictureRow>()
    for (const pic of candidatePictures) {
      if (!bySha.has(pic.sha256)) {
        bySha.set(pic.sha256, pic)
      }
    }
    for (const sha of requiredSha256s) {
      const pic = bySha.get(sha)
      if (!pic) {
        throw new MarketError('图片尚未上传或已失效，请重新上传', 409, 'picture_missing')
      }
      resolvedPictures.push(pic)
    }
  }

  // The market_files row exists before uploading so any failure is tracked for garbage collection.
  const storageKey =
    validated.kind === 'theme'
      ? `market/themes/${randomUUID()}.json`
      : `market/keyboards/${randomUUID()}.json`
  const fileRow = await prisma.marketFile.create({
    data: {
      id: generateMarketItemId(),
      userId: session.id,
      itemId: null,
      size: validated.contentBytes,
      sha256: validated.contentHash,
      storageKey,
      inPublic: false,
      createAt: new Date(),
    },
    select: { id: true, storageKey: true },
  })

  // Upload to private bucket and publish JSON + all theme pictures to CDN outside any DB lock.
  // Pictures go public before the item row becomes visible; on failure the JSON file is demoted
  // immediately while unused user pictures stay untouched until they expire after 1 hour.
  try {
    await withStorageKeyLock(fileRow.storageKey, async () => {
      await putObject(fileRow.storageKey, validated.content, { sha256: validated.contentHash })
      await publishObject(fileRow.storageKey)
    })
  } catch (error) {
    console.error('[market] failed to upload/publish item file:', fileRow.id, error)
    await demoteUnlinkedMarketFile(fileRow.id, fileRow.storageKey, {
      detachUser: true,
      keepInPublic: true,
    })
    throw new MarketError('文件上传失败，请稍后重试', 503, 'unavailable')
  }

  const attemptedPictures: ResolvedPictureRow[] = []
  for (const pic of resolvedPictures) {
    attemptedPictures.push(pic)
    try {
      await withStorageKeysLock([pic.storageKey, pic.previewKey], async () => {
        await prisma.marketPicture.updateMany({
          where: { id: pic.id },
          data: { inPublic: true },
        })
        await publishObject(pic.storageKey)
        await publishObject(pic.previewKey)
      })
    } catch (error) {
      const missing = isObjectNotFoundError(error)
      console.error('[market] failed to publish theme picture:', pic.id, error)
      await demoteUnlinkedMarketFile(fileRow.id, fileRow.storageKey, { detachUser: true })
      if (missing) {
        // Detach instead of deleting: nobody can link it any more, a commit that already did wins,
        // and the next upload of the same bytes gets a fresh row. Garbage collection removes the rest.
        await prisma.marketPicture.updateMany({
          where: { id: pic.id, itemId: null },
          data: { userId: null, inPublic: true },
        })
      }
      await syncLinkedItemsForPictures(attemptedPictures)
      if (missing) {
        throw new MarketError('图片尚未上传或已失效，请重新上传', 409, 'picture_missing')
      }
      throw new MarketError('文件上传失败，请稍后重试', 503, 'unavailable')
    }
  }

  const sortedPictureIds = resolvedPictures.map((p) => p.id).sort()

  // Serialize per user so concurrent uploads cannot bypass the 30-item limit
  // and concurrent retries cleanly return the existing row without duplicating.
  let result: { item: OwnMarketItem; created: boolean }
  try {
    result = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
        await tx.$executeRaw`SET LOCAL statement_timeout = '10s'`
        await tx.$queryRaw`SELECT id FROM "users" WHERE id = ${session.id} FOR UPDATE`

        const existing = await tx.marketItem.findUnique({
          where: {
            userId_kind_contentHash: {
              userId: session.id,
              kind: validated.kind,
              contentHash: validated.contentHash,
            },
          },
          select: MARKET_ITEM_META_SELECT,
        })

        if (existing) {
          return { item: toOwnItem(existing), created: false }
        }

        const currentCount = await tx.marketItem.count({
          where: { userId: session.id, status: 'PUBLISHED' },
        })
        if (currentCount >= MARKET_ITEM_LIMIT) {
          throw new MarketError(`每位用户最多分享 ${MARKET_ITEM_LIMIT} 个条目`, 409, 'limit_reached')
        }

        if (sortedPictureIds.length > 0) {
          const lockedPics = await tx.$queryRaw<
            Array<{ id: string; userId: number | null; itemId: string | null; ageMs: number }>
          >`
            SELECT id, "userId", "itemId",
                   (EXTRACT(EPOCH FROM ((clock_timestamp() AT TIME ZONE 'UTC') - "createAt")) * 1000)::double precision AS "ageMs"
            FROM "market_pictures"
            WHERE id IN (${Prisma.join(sortedPictureIds)})
            ORDER BY id ASC
            FOR UPDATE
          `
          // Re-check age against DB clock inside the committing transaction: with statement_timeout=10s,
          // commit completes strictly before 59m10s, leaving a 50s disjoint gap before GC at 60m.
          if (
            lockedPics.length !== sortedPictureIds.length ||
            lockedPics.some(
              (p) =>
                p.userId !== session.id ||
                p.itemId !== null ||
                p.ageMs >= MARKET_PICTURE_LINK_MAX_AGE_MS,
            )
          ) {
            throw new MarketError('图片已被使用或已失效，请重新上传', 409, 'picture_missing')
          }
        }

        const now = new Date()
        const itemId = generateMarketItemId()
        await tx.marketItem.create({
          data: {
            id: itemId,
            userId: session.id,
            kind: validated.kind,
            name: validated.name,
            description: validated.description,
            formatVersion: validated.formatVersion,
            content: validated.content,
            contentHash: validated.contentHash,
            contentBytes: validated.contentBytes,
            status: 'PUBLISHED',
            createAt: now,
            publishedAt: now,
          },
        })
        await tx.marketFile.update({
          where: { id: fileRow.id },
          data: { itemId, inPublic: true },
        })
        if (sortedPictureIds.length > 0) {
          const linked = await tx.marketPicture.updateMany({
            where: {
              id: { in: sortedPictureIds },
              userId: session.id,
              itemId: null,
            },
            data: { itemId, inPublic: true },
          })
          if (linked.count !== sortedPictureIds.length) {
            throw new MarketError('图片已被使用或已失效，请重新上传', 409, 'picture_missing')
          }
        }

        const created = await tx.marketItem.findUniqueOrThrow({
          where: { id: itemId },
          select: MARKET_ITEM_META_SELECT,
        })

        return { item: toOwnItem(created), created: true }
      },
      { timeout: 10_000 },
    )
  } catch (error) {
    await demoteUnlinkedMarketFile(fileRow.id, fileRow.storageKey, { detachUser: true })
    await syncLinkedItemsForPictures(resolvedPictures)
    throw error
  }

  if (!result.created) {
    await demoteUnlinkedMarketFile(fileRow.id, fileRow.storageKey, { detachUser: true })
    await syncLinkedItemsForPictures(resolvedPictures)
  }

  await collectMarketFileGarbage()
  return result
}

export async function getMarketItem(
  id: string,
  request: Request,
): Promise<{ item: PublicMarketItem | OwnMarketItem; isPrivate: boolean }> {
  assertItemId(id)
  enforcePublicMarketReadRateLimit(request)

  const row = await prisma.marketItem.findUnique({
    where: { id },
    select: MARKET_ITEM_META_SELECT,
  })

  if (!row) {
    throw new MarketError('条目不存在', 404, 'not_found')
  }

  if (row.status === 'HIDDEN') {
    const allowed = await canReadHiddenItem(row.userId, request)
    if (!allowed) {
      throw new MarketError('条目不存在', 404, 'not_found')
    }
    return { item: toOwnItem(row), isPrivate: true }
  }

  return { item: toPublicItem(row), isPrivate: false }
}

function matchesIfNoneMatch(headerValue: string | null, contentHash: string): boolean {
  if (!headerValue) return false
  for (const part of headerValue.split(',')) {
    const trimmed = part.trim()
    if (trimmed === '*') return true
    const unwrapped = trimmed.replace(/^W\//i, '').replace(/^"|"$/g, '')
    if (unwrapped === contentHash) return true
  }
  return false
}

export async function getMarketItemContentResponse(
  id: string,
  request: Request,
): Promise<Response> {
  assertItemId(id)
  enforcePublicMarketReadRateLimit(request)

  const row = await prisma.marketItem.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      kind: true,
      status: true,
      content: true,
      contentHash: true,
    },
  })

  if (!row) {
    throw new MarketError('条目不存在', 404, 'not_found')
  }

  const isPrivate = row.status === 'HIDDEN'
  if (isPrivate) {
    const allowed = await canReadHiddenItem(row.userId, request)
    if (!allowed) {
      throw new MarketError('条目不存在', 404, 'not_found')
    }
  }

  const etag =
    row.kind === 'scheme'
      ? createHash('sha256').update(row.content, 'utf8').digest('hex')
      : row.contentHash

  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    ETag: `"${etag}"`,
    'Cache-Control': isPrivate ? 'private, no-store' : 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    ...(isPrivate ? { Vary: 'Authorization' } : {}),
  }

  if (matchesIfNoneMatch(request.headers.get('if-none-match'), etag)) {
    return new NextResponse(null, { status: 304, headers })
  }

  return new NextResponse(row.content, { status: 200, headers })
}

export async function listOwnMarketItems(searchParams?: URLSearchParams): Promise<{
  items: OwnMarketItem[]
  limit: number
}> {
  const session = await requireMarketSession()
  const includeSchemes = searchParams?.get('schemes') === '1'
  const rows = await prisma.marketItem.findMany({
    where: {
      userId: session.id,
      ...(includeSchemes ? {} : { kind: { in: ['theme', 'keyboard'] } }),
    },
    orderBy: [{ createAt: 'desc' }, { id: 'desc' }],
    select: MARKET_ITEM_META_SELECT,
  })
  return {
    items: rows.map(toOwnItem),
    limit: MARKET_ITEM_LIMIT,
  }
}

export async function updateOwnMarketItem(
  id: string,
  request: Request,
): Promise<{ item: OwnMarketItem }> {
  assertItemId(id)
  const session = await requireMarketSession()

  // Per-user PATCH rate limit (30/hour) to prevent unbounded file churn (M2).
  const rate = await consumeRateLimit(`market:patch:user:${session.id}`, {
    limit: MARKET_PATCH_RATE_LIMIT,
    windowMs: MARKET_PATCH_RATE_WINDOW_MS,
  })
  if (!rate.allowed) {
    const retryAfterSeconds = Math.max(1, Math.ceil(rate.retryAfterMs / 1000))
    throw new MarketError('修改过于频繁，请稍后再试', 429, 'rate_limited', retryAfterSeconds)
  }

  const rawBody = await readLimitedJson(request, MARKET_PATCH_MAX_REQUEST_BYTES)

  const existing = await prisma.marketItem.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      kind: true,
      name: true,
      description: true,
      source: true,
      content: true,
      contentHash: true,
      status: true,
    },
  })

  if (!existing) {
    throw new MarketError('条目不存在', 404, 'not_found')
  }
  if (existing.userId !== session.id) {
    if (existing.status === 'HIDDEN') {
      throw new MarketError('条目不存在', 404, 'not_found')
    }
    throw new MarketError('无权修改他人的条目', 403, 'forbidden')
  }

  if (existing.kind === 'scheme') {
    if (!isPlainObject(rawBody)) {
      throw new MarketError('请求格式错误', 400, 'invalid')
    }
    assertOnlyAllowedKeys(rawBody, ALLOWED_SCHEME_PATCH_KEYS)

    const hasName =
      Object.prototype.hasOwnProperty.call(rawBody, 'name') && rawBody.name !== undefined
    const hasDescription =
      Object.prototype.hasOwnProperty.call(rawBody, 'description') &&
      rawBody.description !== undefined
    const hasSource =
      Object.prototype.hasOwnProperty.call(rawBody, 'source') && rawBody.source !== undefined
    if (!hasName && !hasDescription && !hasSource) {
      throw new MarketError('至少需要修改名称、介绍或来源', 400, 'invalid')
    }

    const nextName = hasName ? validateAndCleanName(rawBody.name) : undefined
    const nextDescription = hasDescription
      ? validateAndCleanDescription(rawBody.description)
      : undefined
    const nextSource = hasSource ? validateAndCleanSchemeSource(rawBody.source) : undefined

    if (nextName !== undefined && containsBlockedSafetyTerm(nextName)) {
      throw new MarketError('名称包含不合规内容，请修改后重试', 422, 'text_rejected')
    }
    if (nextDescription !== undefined && nextDescription.length > 0 && containsBlockedSafetyTerm(nextDescription)) {
      throw new MarketError('介绍包含不合规内容，请修改后重试', 422, 'text_rejected')
    }
    if (nextSource !== undefined && nextSource.length > 0 && containsBlockedSafetyTerm(nextSource)) {
      throw new MarketError('来源包含不合规内容，请修改后重试', 422, 'text_rejected')
    }

    // Lock row so concurrent scheme PATCHes never overwrite each other's fields (S5).
    const updated = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
        const [locked] = await tx.$queryRaw<
          Array<{
            id: string
            userId: number
            status: MarketItemStatus
            name: string
            description: string
            source: string | null
          }>
        >`
          SELECT id, "userId", status, name, description, source
          FROM "market_items"
          WHERE id = ${existing.id}
          FOR UPDATE
        `
        if (!locked) {
          throw new MarketError('条目不存在', 404, 'not_found')
        }
        if (locked.userId !== session.id) {
          throw new MarketError('无权修改他人的条目', 403, 'forbidden')
        }
        const name = nextName ?? locked.name
        const description = nextDescription ?? locked.description
        const source = nextSource ?? locked.source ?? ''
        return await tx.marketItem.update({
          where: { id: locked.id },
          data: { name, description, source },
          select: MARKET_ITEM_META_SELECT,
        })
      },
      { timeout: 10_000 },
    )
    await collectMarketFileGarbage()
    return { item: toOwnItem(updated) }
  }

  const updatedData = validateAndApplyMarketPatch(existing, rawBody)

  if (updatedData.contentHash === existing.contentHash) {
    const updated = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
        const [locked] = await tx.$queryRaw<
          Array<{ id: string; userId: number; contentHash: string }>
        >`
          SELECT id, "userId", "contentHash"
          FROM "market_items"
          WHERE id = ${existing.id}
          FOR UPDATE
        `
        if (!locked) {
          throw new MarketError('条目不存在', 404, 'not_found')
        }
        if (locked.userId !== session.id) {
          throw new MarketError('无权修改他人的条目', 403, 'forbidden')
        }
        if (locked.contentHash !== existing.contentHash) {
          throw new MarketError('条目已被修改，请重试', 503, 'unavailable')
        }
        return await tx.marketItem.update({
          where: { id: locked.id },
          data: {
            name: updatedData.name,
            description: updatedData.description,
          },
          select: MARKET_ITEM_META_SELECT,
        })
      },
      { timeout: 10_000 },
    )
    await collectMarketFileGarbage()
    return { item: toOwnItem(updated) }
  }

  // Pre-check duplicate content before creating a file or touching object storage (M2).
  const duplicate = await prisma.marketItem.findUnique({
    where: {
      userId_kind_contentHash: {
        userId: session.id,
        kind: existing.kind,
        contentHash: updatedData.contentHash,
      },
    },
    select: { id: true },
  })
  if (duplicate && duplicate.id !== existing.id) {
    throw new MarketError('已存在相同内容的分享条目', 400, 'invalid')
  }

  assertObjectStorageAvailable()

  const storageKey =
    existing.kind === 'theme'
      ? `market/themes/${randomUUID()}.json`
      : `market/keyboards/${randomUUID()}.json`
  const newFile = await prisma.marketFile.create({
    data: {
      id: generateMarketItemId(),
      userId: session.id,
      itemId: null,
      size: updatedData.contentBytes,
      sha256: updatedData.contentHash,
      storageKey,
      inPublic: false,
      createAt: new Date(),
    },
    select: { id: true, storageKey: true },
  })

  try {
    await withStorageKeyLock(newFile.storageKey, async () => {
      await putObject(newFile.storageKey, updatedData.content, { sha256: updatedData.contentHash })
      if (existing.status === 'PUBLISHED') {
        await publishObject(newFile.storageKey)
      }
    })
  } catch (error) {
    console.error('[market] failed to upload patched item file:', newFile.id, error)
    await demoteUnlinkedMarketFile(newFile.id, newFile.storageKey, {
      detachUser: true,
      keepInPublic: existing.status === 'PUBLISHED',
    })
    throw new MarketError('文件上传失败，请稍后重试', 503, 'unavailable')
  }

  try {
    const { updated, replacedFile } = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
        await tx.$executeRaw`SET LOCAL statement_timeout = '10s'`
        const [locked] = await tx.$queryRaw<
          Array<{ id: string; userId: number; status: MarketItemStatus; contentHash: string }>
        >`
          SELECT id, "userId", status, "contentHash"
          FROM "market_items"
          WHERE id = ${existing.id}
          FOR UPDATE
        `
        if (!locked) {
          throw new MarketError('条目不存在', 404, 'not_found')
        }
        if (locked.userId !== session.id) {
          throw new MarketError('无权修改他人的条目', 403, 'forbidden')
        }
        if (locked.status !== existing.status) {
          throw new MarketError('条目状态已变化，请重试', 503, 'unavailable')
        }
        if (locked.contentHash !== existing.contentHash) {
          throw new MarketError('条目已被修改，请重试', 503, 'unavailable')
        }

        const oldFile = await tx.marketFile.findUnique({
          where: { itemId: existing.id },
          select: { id: true, storageKey: true, inPublic: true },
        })
        if (oldFile) {
          await tx.marketFile.update({
            where: { id: oldFile.id },
            data: {
              itemId: null,
              userId: null,
              // R1: never clear an existing inPublic=true mark (e.g. after a failed hide).
              inPublic: oldFile.inPublic || existing.status === 'PUBLISHED',
            },
          })
        }

        await tx.marketItem.update({
          where: { id: existing.id },
          data: {
            name: updatedData.name,
            description: updatedData.description,
            content: updatedData.content,
            contentHash: updatedData.contentHash,
            contentBytes: updatedData.contentBytes,
          },
        })

        await tx.marketFile.update({
          where: { id: newFile.id },
          data: {
            itemId: existing.id,
            inPublic: existing.status === 'PUBLISHED',
          },
        })

        const fresh = await tx.marketItem.findUniqueOrThrow({
          where: { id: existing.id },
          select: MARKET_ITEM_META_SELECT,
        })
        return { updated: fresh, replacedFile: oldFile }
      },
      { timeout: 10_000 },
    )

    if (replacedFile && (replacedFile.inPublic || existing.status === 'PUBLISHED')) {
      await demoteUnlinkedMarketFile(replacedFile.id, replacedFile.storageKey, { detachUser: true })
    }
    await collectMarketFileGarbage()
    return { item: toOwnItem(updated) }
  } catch (error) {
    await demoteUnlinkedMarketFile(newFile.id, newFile.storageKey, { detachUser: true })
    await collectMarketFileGarbage()
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new MarketError('已存在相同内容的分享条目', 400, 'invalid')
    }
    throw error
  }
}

export async function deleteOwnMarketItem(id: string): Promise<void> {
  assertItemId(id)
  const session = await requireMarketSession()

  const { detachedFile, detachedPictures } = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
      const [existing] = await tx.$queryRaw<
        Array<{ id: string; userId: number; status: MarketItemStatus }>
      >`
        SELECT id, "userId", status
        FROM "market_items"
        WHERE id = ${id}
        FOR UPDATE
      `

      if (!existing) {
        throw new MarketError('条目不存在', 404, 'not_found')
      }
      if (existing.userId !== session.id) {
        if (existing.status === 'HIDDEN') {
          throw new MarketError('条目不存在', 404, 'not_found')
        }
        throw new MarketError('无权删除他人的条目', 403, 'forbidden')
      }
      if (existing.status === 'HIDDEN') {
        throw new MarketError('已隐藏的条目无法删除', 403, 'forbidden')
      }

      const file = await tx.marketFile.findUnique({
        where: { itemId: existing.id },
        select: { id: true, storageKey: true },
      })
      if (file) {
        await tx.marketFile.update({
          where: { id: file.id },
          data: { itemId: null, userId: null, inPublic: true },
        })
      }

      const pictures = await tx.marketPicture.findMany({
        where: { itemId: existing.id },
        orderBy: [{ createAt: 'asc' }, { id: 'asc' }],
        select: { id: true, storageKey: true, previewKey: true },
      })
      if (pictures.length > 0) {
        await tx.marketPicture.updateMany({
          where: { id: { in: pictures.map((p) => p.id) } },
          data: { itemId: null, userId: null, inPublic: true },
        })
      }

      await tx.marketItem.delete({
        where: { id: existing.id },
      })
      return { detachedFile: file, detachedPictures: pictures }
    },
    { timeout: 10_000 },
  )

  // Immediately pull the deleted item's file off the public CDN and delete its picture objects
  // without failing DELETE if the store is temporarily unreachable (inPublic stays true for GC).
  if (isObjectStorageConfigured()) {
    if (detachedFile) {
      await demoteUnlinkedMarketFile(detachedFile.id, detachedFile.storageKey, { detachUser: true })
    }
    for (const pic of detachedPictures) {
      try {
        await deleteUnlinkedMarketAsset('picture', pic.id, [pic.storageKey, pic.previewKey])
      } catch (error) {
        console.error('[market] failed to delete picture for deleted item:', pic.id, error)
      }
    }
  }

  await collectMarketFileGarbage()
}

export async function recordMarketDownload(
  id: string,
  request: Request,
  rawPlatform?: string | null,
): Promise<MarketStatsResult> {
  assertItemId(id)
  const userId = await getOptionalSessionId(request)
  // A login that no longer works is not an anonymous person: it would count the same one twice.
  if (userId === null && request.headers.has('authorization')) {
    throw new MarketError('请先登录', 401, 'unauthorized')
  }
  const ip = extractClientIp(request)
  const platform =
    rawPlatform !== undefined
      ? parseMarketDownloadPlatform(rawPlatform)
      : getDownloadPlatformFromRequest(request)

  if (userId === null && !ip) {
    const item = await prisma.marketItem.findUnique({
      where: { id },
      select: { status: true, downloadCount: true, likeCount: true },
    })
    if (!item || item.status !== 'PUBLISHED') {
      throw new MarketError('条目不存在', 404, 'not_found')
    }
    return {
      downloadCount: item.downloadCount,
      likeCount: item.likeCount,
      liked: false,
    }
  }

  const rateKey =
    userId !== null ? `market:download:user:${userId}` : `market:download:ip:${hashIp(ip)}`
  const rate = await consumeRateLimit(rateKey, {
    limit: MARKET_DOWNLOAD_RATE_LIMIT,
    windowMs: MARKET_DOWNLOAD_RATE_WINDOW_MS,
  })
  if (!rate.allowed) {
    const retryAfterSeconds = Math.max(1, Math.ceil(rate.retryAfterMs / 1000))
    throw new MarketError('操作过于频繁，请稍后再试', 429, 'rate_limited', retryAfterSeconds)
  }

  return await prisma.$transaction(async (tx) => {
    // Without this a waiting request keeps its pool connection until the other one is done.
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
    const [item] = await tx.$queryRaw<
      Array<{
        id: string
        userId: number
        status: MarketItemStatus
        downloadCount: number
        likeCount: number
      }>
    >`
      SELECT id, "userId", status, "downloadCount", "likeCount"
      FROM "market_items"
      WHERE id = ${id}
      FOR UPDATE
    `
    if (!item || item.status !== 'PUBLISHED') {
      throw new MarketError('条目不存在', 404, 'not_found')
    }

    if (userId !== null) {
      const userKey = userDownloadActorKey(userId, platform)
      const userRows = await tx.marketDownload.findMany({
        where: { itemId: item.id, userId },
        select: { actorKey: true, likedAt: true },
      })
      const liked = userRows.some((row) => row.likedAt !== null)
      if (
        userRows.some((row) => row.actorKey === userKey) ||
        userRows.length >= MARKET_MAX_DOWNLOADS_PER_USER_ITEM
      ) {
        return {
          downloadCount: item.downloadCount,
          likeCount: item.likeCount,
          liked,
        }
      }

      if (ip) {
        const anonKey = deriveAnonymousDownloadActorKey(item.id, ip, platform)
        const takenOver = await tx.$queryRaw<Array<{ likedAt: Date | null }>>`
          UPDATE "market_downloads"
          SET "actorKey" = ${userKey}, "userId" = ${userId}
          WHERE "itemId" = ${item.id}
            AND "actorKey" = ${anonKey}
            AND "userId" IS NULL
          RETURNING "likedAt"
        `
        if (takenOver.length > 0) {
          return {
            downloadCount: item.downloadCount,
            likeCount: item.likeCount,
            liked: liked || takenOver[0].likedAt !== null,
          }
        }
      }

      const inserted = await tx.$queryRaw<Array<{ actorKey: string }>>`
        INSERT INTO "market_downloads" ("itemId", "actorKey", "userId", "createAt")
        VALUES (${item.id}, ${userKey}, ${userId}, ${new Date()})
        ON CONFLICT ("itemId", "actorKey") DO NOTHING
        RETURNING "actorKey"
      `
      if (inserted.length > 0) {
        const [updated] = await tx.$queryRaw<
          Array<{ downloadCount: number; likeCount: number }>
        >`
          UPDATE "market_items"
          SET "downloadCount" = "downloadCount" + 1
          WHERE id = ${item.id}
          RETURNING "downloadCount", "likeCount"
        `
        return {
          downloadCount: updated.downloadCount,
          likeCount: updated.likeCount,
          liked,
        }
      }

      return {
        downloadCount: item.downloadCount,
        likeCount: item.likeCount,
        liked,
      }
    }

    const anonKey = deriveAnonymousDownloadActorKey(item.id, ip, platform)
    const anonRows = await tx.marketDownload.findMany({
      where: {
        itemId: item.id,
        actorKey: { in: allAnonymousDownloadActorKeys(item.id, ip) },
      },
      select: { actorKey: true },
    })
    if (
      anonRows.some((row) => row.actorKey === anonKey) ||
      anonRows.length >= MARKET_MAX_DOWNLOADS_PER_USER_ITEM
    ) {
      return {
        downloadCount: item.downloadCount,
        likeCount: item.likeCount,
        liked: false,
      }
    }

    const inserted = await tx.$queryRaw<Array<{ actorKey: string }>>`
      INSERT INTO "market_downloads" ("itemId", "actorKey", "userId", "createAt")
      VALUES (${item.id}, ${anonKey}, NULL, ${new Date()})
      ON CONFLICT ("itemId", "actorKey") DO NOTHING
      RETURNING "actorKey"
    `
    if (inserted.length > 0) {
      const [updated] = await tx.$queryRaw<Array<{ downloadCount: number; likeCount: number }>>`
        UPDATE "market_items"
        SET "downloadCount" = "downloadCount" + 1
        WHERE id = ${item.id}
        RETURNING "downloadCount", "likeCount"
      `
      return {
        downloadCount: updated.downloadCount,
        likeCount: updated.likeCount,
        liked: false,
      }
    }

    return {
      downloadCount: item.downloadCount,
      likeCount: item.likeCount,
      liked: false,
    }
  })
}

export async function setMarketItemLike(
  id: string,
  request: Request,
): Promise<MarketStatsResult> {
  assertItemId(id)
  const session = await requireMarketSession()

  const rate = await consumeRateLimit(`market:like:user:${session.id}`, {
    limit: MARKET_LIKE_RATE_LIMIT,
    windowMs: MARKET_LIKE_RATE_WINDOW_MS,
  })
  if (!rate.allowed) {
    const retryAfterSeconds = Math.max(1, Math.ceil(rate.retryAfterMs / 1000))
    throw new MarketError('操作过于频繁，请稍后再试', 429, 'rate_limited', retryAfterSeconds)
  }

  const rawBody = await readLimitedJson(request, MARKET_LIKE_MAX_REQUEST_BYTES)
  if (!isPlainObject(rawBody)) {
    throw new MarketError('请求格式错误', 400, 'invalid')
  }
  assertOnlyAllowedKeys(rawBody, ALLOWED_LIKE_KEYS)
  if (typeof rawBody.liked !== 'boolean') {
    throw new MarketError('liked 必须是布尔值', 400, 'invalid')
  }
  const desiredLiked = rawBody.liked

  return await prisma.$transaction(async (tx) => {
    // Without this a waiting request keeps its pool connection until the other one is done.
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
    const [item] = await tx.$queryRaw<
      Array<{
        id: string
        userId: number
        status: MarketItemStatus
        downloadCount: number
        likeCount: number
      }>
    >`
      SELECT id, "userId", status, "downloadCount", "likeCount"
      FROM "market_items"
      WHERE id = ${id}
      FOR UPDATE
    `
    if (!item || item.status !== 'PUBLISHED') {
      throw new MarketError('条目不存在', 404, 'not_found')
    }
    if (item.userId === session.id) {
      throw new MarketError('不能给自己的分享点喜欢', 403, 'own_item')
    }

    const downloads = await tx.marketDownload.findMany({
      where: { itemId: item.id, userId: session.id },
      orderBy: [{ createAt: 'asc' }, { actorKey: 'asc' }],
      select: { actorKey: true, likedAt: true },
    })
    if (downloads.length === 0) {
      throw new MarketError('下载后才能喜欢', 409, 'not_downloaded')
    }

    const alreadyLiked = downloads.some((row) => row.likedAt !== null)
    if (desiredLiked === alreadyLiked) {
      return {
        downloadCount: item.downloadCount,
        likeCount: item.likeCount,
        liked: alreadyLiked,
      }
    }

    if (desiredLiked) {
      await tx.marketDownload.update({
        where: {
          itemId_actorKey: { itemId: item.id, actorKey: downloads[0].actorKey },
        },
        data: { likedAt: new Date() },
      })
      const [updated] = await tx.$queryRaw<Array<{ downloadCount: number; likeCount: number }>>`
        UPDATE "market_items"
        SET "likeCount" = "likeCount" + 1
        WHERE id = ${item.id}
        RETURNING "downloadCount", "likeCount"
      `
      return {
        downloadCount: updated.downloadCount,
        likeCount: updated.likeCount,
        liked: true,
      }
    }

    await tx.marketDownload.updateMany({
      where: {
        itemId: item.id,
        userId: session.id,
        likedAt: { not: null },
      },
      data: { likedAt: null },
    })
    const [updated] = await tx.$queryRaw<Array<{ downloadCount: number; likeCount: number }>>`
      UPDATE "market_items"
      SET "likeCount" = GREATEST(0, "likeCount" - 1)
      WHERE id = ${item.id}
      RETURNING "downloadCount", "likeCount"
    `
    return {
      downloadCount: updated.downloadCount,
      likeCount: updated.likeCount,
      liked: false,
    }
  })
}

export async function listMarketMarks(): Promise<{ items: MarketMarkItem[] }> {
  const session = await requireMarketSession()
  const rows = await prisma.$queryRaw<Array<{ id: string; liked: boolean }>>`
    SELECT
      d."itemId" AS id,
      BOOL_OR(d."likedAt" IS NOT NULL) AS liked
    FROM "market_downloads" d
    INNER JOIN "market_items" i ON i.id = d."itemId"
    WHERE d."userId" = ${session.id}
      AND i.status = 'PUBLISHED'
    GROUP BY d."itemId"
    ORDER BY MAX(d."createAt") DESC, d."itemId" DESC
    LIMIT ${MARKET_MARKS_MAX_ITEMS}
  `
  return {
    items: rows.map((row) => ({
      id: row.id,
      liked: Boolean(row.liked),
    })),
  }
}

export async function reportMarketItem(id: string, request: Request): Promise<void> {
  assertItemId(id)
  const reporterId = await getOptionalSessionId(request)
  const ip = extractClientIp(request)
  if (reporterId === null && !ip) {
    return
  }
  const reporterKey = reporterId !== null ? `u:${reporterId}` : `ip:${hashIp(ip)}`
  const rateKey =
    reporterId !== null ? `market:report:user:${reporterId}` : `market:report:ip:${hashIp(ip)}`
  const rate = await consumeRateLimit(rateKey, {
    limit: MARKET_REPORT_RATE_LIMIT,
    windowMs: MARKET_REPORT_RATE_WINDOW_MS,
  })
  if (!rate.allowed) {
    const retryAfterSeconds = Math.max(1, Math.ceil(rate.retryAfterMs / 1000))
    throw new MarketError('举报过于频繁，请稍后再试', 429, 'rate_limited', retryAfterSeconds)
  }

  const rawBody = await readLimitedJson(request, MARKET_REPORT_MAX_REQUEST_BYTES)
  if (!isPlainObject(rawBody)) {
    throw new MarketError('请求格式错误', 400, 'invalid')
  }
  assertOnlyAllowedKeys(rawBody, ALLOWED_REPORT_KEYS)

  const rawReason = rawBody.reason
  if (typeof rawReason !== 'string' || !VALID_REPORT_REASONS.has(rawReason)) {
    throw new MarketError('举报原因无效', 400, 'invalid')
  }
  const reason = rawReason as MarketReportReason

  let detail: string | null = null
  if (rawBody.detail !== undefined && rawBody.detail !== null) {
    if (typeof rawBody.detail !== 'string') {
      throw new MarketError('补充说明必须是字符串', 400, 'invalid')
    }
    const cleaned = cleanMarketText(rawBody.detail)
    if (charLength(cleaned) > MARKET_REPORT_DETAIL_MAX_CHARS) {
      throw new MarketError(
        `补充说明不能超过 ${MARKET_REPORT_DETAIL_MAX_CHARS} 个字符`,
        400,
        'invalid',
      )
    }
    detail = cleaned.length > 0 ? cleaned : null
  }

  try {
    await prisma.$transaction(async (tx) => {
      const [item] = await tx.$queryRaw<Array<{ id: string; status: MarketItemStatus }>>`
        SELECT id, status FROM "market_items" WHERE id = ${id} FOR UPDATE
      `
      if (!item || item.status !== 'PUBLISHED') {
        throw new MarketError('条目不存在', 404, 'not_found')
      }

      const duplicate = await tx.marketReport.findFirst({
        where: { itemId: item.id, handled: false, reporterKey },
        select: { id: true },
      })
      if (duplicate) {
        return
      }

      const openCount = await tx.marketReport.count({
        where: { itemId: item.id, handled: false },
      })
      if (openCount >= MARKET_MAX_OPEN_REPORTS_PER_ITEM) {
        return
      }

      await tx.marketReport.create({
        data: {
          itemId: item.id,
          reason,
          detail,
          reporterId,
          reporterKey,
          handled: false,
        },
      })
    })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return
    }
    throw error
  }
}

export async function listAdminMarketItems(
  searchParams: URLSearchParams,
): Promise<{ items: AdminMarketItem[] }> {
  const filter = searchParams.get('filter') || 'reported'
  if (filter !== 'reported' && filter !== 'all') {
    throw new MarketError('筛选参数无效', 400, 'invalid')
  }

  const rows = await prisma.marketItem.findMany({
    where:
      filter === 'reported'
        ? { reports: { some: { handled: false } } }
        : undefined,
    orderBy: [{ createAt: 'desc' }, { id: 'desc' }],
    take: MARKET_ADMIN_LIST_LIMIT,
    select: ADMIN_MARKET_ITEM_SELECT,
  })

  return { items: rows.map(toAdminItem) }
}

export async function moderateAdminMarketItem(
  id: string,
  request: Request,
): Promise<{ item: AdminMarketItem }> {
  assertItemId(id)
  const rawBody = await readLimitedJson(request, MARKET_ADMIN_ACTION_MAX_REQUEST_BYTES)
  if (!isPlainObject(rawBody)) {
    throw new MarketError('请求格式错误', 400, 'invalid')
  }
  assertOnlyAllowedKeys(rawBody, ALLOWED_ADMIN_ACTION_KEYS)

  const action = rawBody.action
  if (action !== 'hide' && action !== 'show' && action !== 'dismiss_reports') {
    throw new MarketError('操作类型无效', 400, 'invalid')
  }

  let hideNote: string | null = null
  if (action === 'hide') {
    if (typeof rawBody.note !== 'string') {
      throw new MarketError('隐藏条目必须填写原因', 400, 'invalid')
    }
    const cleaned = cleanMarketText(rawBody.note)
    const len = charLength(cleaned)
    if (len < 1 || len > MARKET_ADMIN_NOTE_MAX_CHARS) {
      throw new MarketError(`原因长度须为 1–${MARKET_ADMIN_NOTE_MAX_CHARS} 个字符`, 400, 'invalid')
    }
    hideNote = cleaned
  }

  if (action === 'dismiss_reports') {
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
        const [locked] = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "market_items" WHERE id = ${id} FOR UPDATE
        `
        if (!locked) {
          throw new MarketError('条目不存在', 404, 'not_found')
        }
        await tx.marketReport.updateMany({
          where: { itemId: id, handled: false },
          data: { handled: true },
        })
      },
      { timeout: 10_000 },
    )
    const fresh = await prisma.marketItem.findUnique({
      where: { id },
      select: ADMIN_MARKET_ITEM_SELECT,
    })
    if (!fresh) {
      throw new MarketError('条目不存在', 404, 'not_found')
    }
    return { item: toAdminItem(fresh) }
  }

  if (action === 'hide') {
    // Database goes first (hidden at once), then sync deletes the public CDN copy.
    // Open reports stay unhandled until sync succeeds so a failed hide remains visible in
    // filter=reported, and GC also converges any HIDDEN item whose file is still inPublic (R1).
    const { hasAssets } = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
        const [locked] = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "market_items" WHERE id = ${id} FOR UPDATE
        `
        if (!locked) {
          throw new MarketError('条目不存在', 404, 'not_found')
        }
        const file = await tx.marketFile.findUnique({
          where: { itemId: id },
          select: { id: true },
        })
        const pictureCount = await tx.marketPicture.count({
          where: { itemId: id },
        })
        if ((file || pictureCount > 0) && !isObjectStorageConfigured()) {
          throw new MarketError('文件存储服务暂不可用，请稍后重试', 503, 'unavailable')
        }
        await tx.marketItem.update({
          where: { id },
          data: { status: 'HIDDEN', note: hideNote },
        })
        return { hasAssets: Boolean(file) || pictureCount > 0 }
      },
      { timeout: 10_000 },
    )

    if (hasAssets || isObjectStorageConfigured()) {
      try {
        await syncMarketItemFileLocation(id)
      } catch (error) {
        if (error instanceof MarketError) throw error
        console.error('[market] syncMarketItemFileLocation failed during admin hide:', id, error)
        throw new MarketError('文件下架失败，请稍后重试', 503, 'unavailable')
      }
    }

    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
        const [locked] = await tx.$queryRaw<Array<{ id: string; status: MarketItemStatus }>>`
          SELECT id, status FROM "market_items" WHERE id = ${id} FOR UPDATE
        `
        if (locked && locked.status === 'HIDDEN') {
          await tx.marketReport.updateMany({
            where: { itemId: id, handled: false },
            data: { handled: true },
          })
        }
      },
      { timeout: 10_000 },
    )

    const fresh = await prisma.marketItem.findUnique({
      where: { id },
      select: ADMIN_MARKET_ITEM_SELECT,
    })
    if (!fresh) {
      throw new MarketError('条目不存在', 404, 'not_found')
    }
    return { item: toAdminItem(fresh) }
  }

  // action === 'show': publish current file + pictures outside the row lock, commit PUBLISHED
  // only if assets did not change underneath us, then run syncMarketItemFileLocation to converge.
  const MAX_SHOW_ATTEMPTS = 5
  for (let attempt = 0; attempt < MAX_SHOW_ATTEMPTS; attempt++) {
    const snapshot = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
        const [locked] = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "market_items" WHERE id = ${id} FOR UPDATE
        `
        if (!locked) return null
        const file = await tx.marketFile.findUnique({
          where: { itemId: id },
          select: { id: true, storageKey: true },
        })
        const pictures = await tx.marketPicture.findMany({
          where: { itemId: id },
          orderBy: [{ createAt: 'asc' }, { id: 'asc' }],
          select: { id: true, storageKey: true, previewKey: true },
        })
        return { file, pictures }
      },
      { timeout: 10_000 },
    )
    if (!snapshot) {
      throw new MarketError('条目不存在', 404, 'not_found')
    }

    const expectedFile = snapshot.file
    const expectedPictures = snapshot.pictures
    const expectedPictureIds = expectedPictures.map((p) => p.id)

    const rollbackShowFailure = async (keepInPublic: boolean) => {
      await syncMarketItemFileLocation(id, { keepInPublic }).catch((syncErr) => {
        console.error('[market] post-failure sync during admin show failed:', id, syncErr)
      })
      if (expectedFile) {
        await demoteUnlinkedMarketFile(expectedFile.id, expectedFile.storageKey, {
          detachUser: false,
          keepInPublic,
        })
      }
      for (const pic of expectedPictures) {
        await demoteUnlinkedMarketPicture(pic.id, pic.storageKey, pic.previewKey, {
          detachUser: false,
          keepInPublic,
        })
      }
    }

    if (expectedFile || expectedPictures.length > 0) {
      assertObjectStorageAvailable()
      let missingFileObject = false

      if (expectedFile) {
        try {
          await withStorageKeyLock(expectedFile.storageKey, async () => {
            await prisma.marketFile.updateMany({
              where: { id: expectedFile.id },
              data: { inPublic: true },
            })
            await publishObject(expectedFile.storageKey)
          })
        } catch (error) {
          if (isObjectNotFoundError(error)) {
            missingFileObject = true
          } else {
            console.error('[market] publishObject failed during admin show:', id, error)
            await rollbackShowFailure(true)
            throw new MarketError('文件上架失败，请稍后重试', 503, 'unavailable')
          }
        }

        if (missingFileObject) {
          const currentFile = await prisma.marketFile.findUnique({
            where: { itemId: id },
            select: { id: true },
          })
          if (currentFile && currentFile.id !== expectedFile.id) {
            continue
          }
          await rollbackShowFailure(false)
          throw new MarketError('文件上架失败，请稍后重试', 503, 'unavailable')
        }
      }

      for (const pic of expectedPictures) {
        try {
          await withStorageKeysLock([pic.storageKey, pic.previewKey], async () => {
            await prisma.marketPicture.updateMany({
              where: { id: pic.id },
              data: { inPublic: true },
            })
            await publishObject(pic.storageKey)
            await publishObject(pic.previewKey)
          })
        } catch (error) {
          console.error('[market] publishObject failed for picture during admin show:', id, pic.id, error)
          await rollbackShowFailure(!isObjectNotFoundError(error))
          throw new MarketError('文件上架失败，请稍后重试', 503, 'unavailable')
        }
      }
    }

    const commitResult = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
        const [locked] = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "market_items" WHERE id = ${id} FOR UPDATE
        `
        if (!locked) {
          return { outcome: 'deleted' as const }
        }
        const currentFile = await tx.marketFile.findUnique({
          where: { itemId: id },
          select: { id: true },
        })
        const currentPictures = await tx.marketPicture.findMany({
          where: { itemId: id },
          orderBy: [{ createAt: 'asc' }, { id: 'asc' }],
          select: { id: true },
        })
        const picturesMatch =
          currentPictures.length === expectedPictureIds.length &&
          currentPictures.every((p, i) => p.id === expectedPictureIds[i])
        if ((currentFile?.id ?? null) !== (expectedFile?.id ?? null) || !picturesMatch) {
          return { outcome: 'file_changed' as const }
        }
        await tx.marketItem.update({
          where: { id },
          data: { status: 'PUBLISHED', note: null },
        })
        return { outcome: 'committed' as const }
      },
      { timeout: 10_000 },
    )

    if (commitResult.outcome === 'deleted') {
      if (expectedFile) {
        await demoteUnlinkedMarketFile(expectedFile.id, expectedFile.storageKey, {
          detachUser: true,
        })
      }
      for (const pic of expectedPictures) {
        await demoteUnlinkedMarketPicture(pic.id, pic.storageKey, pic.previewKey, {
          detachUser: true,
        })
      }
      throw new MarketError('条目不存在', 404, 'not_found')
    }

    if (commitResult.outcome === 'file_changed') {
      if (expectedFile) {
        await demoteUnlinkedMarketFile(expectedFile.id, expectedFile.storageKey, {
          detachUser: false,
        })
      }
      for (const pic of expectedPictures) {
        await demoteUnlinkedMarketPicture(pic.id, pic.storageKey, pic.previewKey, {
          detachUser: false,
        })
      }
      continue
    }

    if (expectedFile || expectedPictures.length > 0 || isObjectStorageConfigured()) {
      try {
        await syncMarketItemFileLocation(id)
      } catch (error) {
        if (error instanceof MarketError) throw error
        console.error('[market] syncMarketItemFileLocation failed during admin show:', id, error)
        throw new MarketError('文件上架失败，请稍后重试', 503, 'unavailable')
      }
    }

    const fresh = await prisma.marketItem.findUnique({
      where: { id },
      select: ADMIN_MARKET_ITEM_SELECT,
    })
    if (!fresh) {
      throw new MarketError('条目不存在', 404, 'not_found')
    }
    return { item: toAdminItem(fresh) }
  }

  throw new MarketError('条目状态正在变更，请稍后重试', 503, 'unavailable')
}
