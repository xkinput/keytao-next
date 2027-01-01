import { randomUUID } from 'node:crypto'
import type { MarketItemStatus, Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { readLimitedJson } from '@/lib/limitedJsonBody'
import {
  deleteObject,
  headObject,
  isObjectNotFoundError,
  isObjectStorageConfigured,
  PRESIGN_EXPIRY_SECONDS,
  presignPut,
  publishObject,
  unpublishObject,
} from '@/lib/objectStorage'
import { PACKAGE_UPLOAD_RETENTION_MS } from '@/lib/schemeSync'
import { containsBlockedSafetyTerm } from '@/lib/services/aiPredictSafety'
import { MARKET_PICTURE_ORPHAN_RETENTION_MS } from '@/lib/services/marketPictures'
import { consumeRateLimit } from '@/lib/sharedRateLimit'
import {
  assertJsonDepthWithinLimit,
  assertOnlyAllowedKeys,
  charLength,
  cleanMarketText,
  containsDataImage,
  generateMarketItemId,
  isPlainObject,
  ITEM_ID_PATTERN,
  MARKET_ITEM_LIMIT,
  MARKET_ITEM_META_SELECT,
  MarketError,
  requireMarketSession,
  toOwnItem,
  validateAndCleanDescription,
  validateAndCleanName,
  type OwnMarketItem,
} from '@/lib/services/market'

export const MARKET_SCHEME_LIMIT = 10
export const MARKET_SCHEME_OPEN_UPLOAD_LIMIT = 3
export const MARKET_SCHEME_MAX_PACKAGE_BYTES = 30 * 1024 * 1024
export const MARKET_SCHEME_MAX_INFO_BYTES = 64 * 1024
export const MARKET_SCHEME_MAX_JSON_DEPTH = 8
export const MARKET_SCHEME_INFO_VERSION = 1
export const MARKET_SCHEME_SOURCE_MIN_CHARS = 1
export const MARKET_SCHEME_SOURCE_MAX_CHARS = 300
export const MARKET_PACKAGE_MAX_REQUEST_BYTES = 4 * 1024
export const MARKET_PACKAGE_RATE_LIMIT = 30
export const MARKET_PACKAGE_RATE_WINDOW_MS = 60 * 60 * 1000

// A package row can only be linked while strictly younger than the upload URL lifetime (600s),
// leaving a 60s buffer before garbage collection becomes eligible at PACKAGE_UPLOAD_RETENTION_MS (660s).
export const MARKET_PACKAGE_LINK_MAX_AGE_MS = PRESIGN_EXPIRY_SECONDS * 1000
export const MARKET_GARBAGE_BATCH_LIMIT = 5

const SCHEME_ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/
const SCHEME_MAX_SCHEMAS = 50
const SCHEME_NAME_MAX_CHARS = 100
const SCHEME_VERSION_MAX_CHARS = 40
const SCHEME_MAX_AUTHORS = 20
const SCHEME_AUTHOR_MAX_CHARS = 100
const SCHEME_DESC_MAX_CHARS = 500
const SCHEME_MAX_SWITCHES = 40
const SCHEME_SWITCH_MIN_STATES = 2
const SCHEME_SWITCH_MAX_STATES = 12
const SCHEME_SWITCH_STATE_MAX_CHARS = 40
const SCHEME_PAGE_SIZE_MIN = 1
const SCHEME_PAGE_SIZE_MAX = 100
const SCHEME_MAX_REVERSE_LOOKUP = 10
const SCHEME_REVERSE_LOOKUP_MAX_CHARS = 40
const SCHEME_MAX_DEPENDENCIES = 40
const SCHEME_MAX_FILES = 200
const SCHEME_FILE_NAME_MAX_CHARS = 260
const SCHEME_MAX_FILE_COUNT = 10_000
const SCHEME_MAX_TOTAL_BYTES = 512 * 1024 * 1024
const SCHEME_MAX_ENTRY_COUNT = 100_000_000

const ALLOWED_PACKAGE_KEYS = new Set<string>(['size', 'sha256'])
const ALLOWED_SCHEME_UPLOAD_KEYS = new Set<string>([
  'kind',
  'name',
  'description',
  'source',
  'packageId',
  'content',
])
const ALLOWED_SCHEME_INFO_KEYS = new Set<string>([
  'version',
  'schemas',
  'entryCount',
  'hasScripts',
  'files',
  'fileCount',
  'totalBytes',
])
const ALLOWED_SCHEMA_ENTRY_KEYS = new Set<string>([
  'id',
  'name',
  'version',
  'authors',
  'description',
  'switches',
  'pageSize',
  'reverseLookup',
  'dependencies',
])
const ALLOWED_FILE_ENTRY_KEYS = new Set<string>(['name', 'size'])

export interface MarketSchemeSummary {
  version?: string
  author?: string
  schemaCount: number
  entryCount: number
  hasScripts: boolean
}

export interface MarketSchemeSchemaEntry {
  id: string
  name?: string
  version?: string
  authors?: string[]
  description?: string
  switches?: string[][]
  pageSize?: number
  reverseLookup?: string[]
  dependencies?: string[]
}

export interface MarketSchemeFileEntry {
  name: string
  size: number
}

export interface MarketSchemeInfo {
  version: 1
  schemas: MarketSchemeSchemaEntry[]
  entryCount: number
  hasScripts: boolean
  files: MarketSchemeFileEntry[]
  fileCount: number
  totalBytes: number
}

export interface ValidatedMarketSchemeUpload {
  kind: 'scheme'
  name: string
  description: string
  source: string
  packageId: string
  formatVersion: 1
  content: string
  schemeSummary: MarketSchemeSummary
}

export function assertObjectStorageAvailable(): void {
  if (!isObjectStorageConfigured()) {
    throw new MarketError('文件存储服务暂不可用，请稍后重试', 503, 'unavailable')
  }
}

export function validateAndCleanSchemeSource(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new MarketError('方案来源不能为空', 400, 'invalid')
  }
  const cleaned = cleanMarketText(raw)
  const len = charLength(cleaned)
  if (len < MARKET_SCHEME_SOURCE_MIN_CHARS || len > MARKET_SCHEME_SOURCE_MAX_CHARS) {
    throw new MarketError(
      `方案来源长度须为 ${MARKET_SCHEME_SOURCE_MIN_CHARS}–${MARKET_SCHEME_SOURCE_MAX_CHARS} 个字符`,
      400,
      'invalid',
    )
  }
  if (containsDataImage(cleaned)) {
    throw new MarketError('不允许包含图片数据', 400, 'invalid')
  }
  return cleaned
}

function cleanTextField(
  raw: unknown,
  label: string,
  minChars: number,
  maxChars: number,
  contentStrings: string[],
): string {
  if (typeof raw !== 'string') {
    throw new MarketError(`${label}必须是字符串`, 400, 'invalid')
  }
  const cleaned = cleanMarketText(raw)
  const len = charLength(cleaned)
  if (len < minChars || len > maxChars) {
    throw new MarketError(`${label}长度无效`, 400, 'invalid')
  }
  if (containsDataImage(cleaned)) {
    throw new MarketError('不允许包含图片数据', 400, 'invalid')
  }
  if (len > 1) {
    contentStrings.push(cleaned)
  }
  return cleaned
}

function assertBoundedInt(raw: unknown, label: string, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < min || raw > max) {
    throw new MarketError(`${label}无效`, 400, 'invalid')
  }
  return raw
}

export function extractSchemeSummary(info: MarketSchemeInfo): MarketSchemeSummary {
  const version = info.schemas.find((s) => s.version)?.version
  const author = info.schemas.find((s) => s.authors && s.authors.length > 0)?.authors?.[0]
  return {
    ...(version ? { version } : {}),
    ...(author ? { author } : {}),
    schemaCount: info.schemas.length,
    entryCount: info.entryCount,
    hasScripts: info.hasScripts,
  }
}

export function parseStoredSchemeSummary(raw: unknown): MarketSchemeSummary | undefined {
  if (!isPlainObject(raw)) return undefined
  const schemaCount = raw.schemaCount
  const entryCount = raw.entryCount
  const hasScripts = raw.hasScripts
  if (
    typeof schemaCount !== 'number' ||
    typeof entryCount !== 'number' ||
    typeof hasScripts !== 'boolean'
  ) {
    return undefined
  }
  const summary: MarketSchemeSummary = {
    schemaCount,
    entryCount,
    hasScripts,
  }
  if (typeof raw.version === 'string' && raw.version.length > 0) {
    summary.version = raw.version
  }
  if (typeof raw.author === 'string' && raw.author.length > 0) {
    summary.author = raw.author
  }
  return summary
}

export function validateAndNormalizeSchemeInfo(rawContent: unknown): {
  content: string
  info: MarketSchemeInfo
  schemeSummary: MarketSchemeSummary
  contentStrings: string[]
} {
  if (typeof rawContent !== 'string') {
    throw new MarketError('content 必须是 JSON 文本', 400, 'invalid')
  }
  if (Buffer.byteLength(rawContent, 'utf8') > MARKET_SCHEME_MAX_INFO_BYTES) {
    throw new MarketError('方案信息超过大小限制', 413, 'too_large')
  }

  let parsedUnknown: unknown
  try {
    parsedUnknown = JSON.parse(rawContent)
  } catch {
    throw new MarketError('内容不是有效的 JSON', 400, 'invalid')
  }

  assertJsonDepthWithinLimit(parsedUnknown, MARKET_SCHEME_MAX_JSON_DEPTH)

  if (!isPlainObject(parsedUnknown)) {
    throw new MarketError('内容根节点必须是 JSON 对象', 400, 'invalid')
  }
  assertOnlyAllowedKeys(parsedUnknown, ALLOWED_SCHEME_INFO_KEYS)

  if (parsedUnknown.version !== MARKET_SCHEME_INFO_VERSION) {
    throw new MarketError('不支持的格式版本', 400, 'invalid')
  }

  if (!Array.isArray(parsedUnknown.schemas)) {
    throw new MarketError('schemas 必须是数组', 400, 'invalid')
  }
  if (parsedUnknown.schemas.length < 1 || parsedUnknown.schemas.length > SCHEME_MAX_SCHEMAS) {
    throw new MarketError(`schemas 数量须为 1–${SCHEME_MAX_SCHEMAS}`, 400, 'invalid')
  }

  const contentStrings: string[] = []
  const normalizedSchemas: MarketSchemeSchemaEntry[] = []

  for (const rawSchema of parsedUnknown.schemas) {
    if (!isPlainObject(rawSchema)) {
      throw new MarketError('schema 条目必须是对象', 400, 'invalid')
    }
    assertOnlyAllowedKeys(rawSchema, ALLOWED_SCHEMA_ENTRY_KEYS)

    if (typeof rawSchema.id !== 'string' || !SCHEME_ID_PATTERN.test(rawSchema.id)) {
      throw new MarketError('schema.id 格式无效', 400, 'invalid')
    }
    if (rawSchema.id.length > 1) {
      contentStrings.push(rawSchema.id)
    }
    const entry: MarketSchemeSchemaEntry = { id: rawSchema.id }

    if (rawSchema.name !== undefined) {
      entry.name = cleanTextField(rawSchema.name, 'schema.name', 1, SCHEME_NAME_MAX_CHARS, contentStrings)
    }

    if (rawSchema.version !== undefined) {
      entry.version = cleanTextField(
        rawSchema.version,
        'schema.version',
        1,
        SCHEME_VERSION_MAX_CHARS,
        contentStrings,
      )
    }

    if (rawSchema.authors !== undefined) {
      if (!Array.isArray(rawSchema.authors) || rawSchema.authors.length > SCHEME_MAX_AUTHORS) {
        throw new MarketError('schema.authors 格式或数量无效', 400, 'invalid')
      }
      const authors: string[] = []
      for (const author of rawSchema.authors) {
        authors.push(
          cleanTextField(author, 'schema.authors', 1, SCHEME_AUTHOR_MAX_CHARS, contentStrings),
        )
      }
      if (authors.length > 0) {
        entry.authors = authors
      }
    }

    if (rawSchema.description !== undefined) {
      const desc = cleanTextField(
        rawSchema.description,
        'schema.description',
        0,
        SCHEME_DESC_MAX_CHARS,
        contentStrings,
      )
      if (desc.length > 0) {
        entry.description = desc
      }
    }

    if (rawSchema.switches !== undefined) {
      if (!Array.isArray(rawSchema.switches) || rawSchema.switches.length > SCHEME_MAX_SWITCHES) {
        throw new MarketError('schema.switches 格式或数量无效', 400, 'invalid')
      }
      const switches: string[][] = []
      for (const group of rawSchema.switches) {
        if (
          !Array.isArray(group) ||
          group.length < SCHEME_SWITCH_MIN_STATES ||
          group.length > SCHEME_SWITCH_MAX_STATES
        ) {
          throw new MarketError('schema.switches 状态组格式无效', 400, 'invalid')
        }
        const states: string[] = []
        for (const state of group) {
          states.push(
            cleanTextField(
              state,
              'schema.switches',
              1,
              SCHEME_SWITCH_STATE_MAX_CHARS,
              contentStrings,
            ),
          )
        }
        const joinedStates = states.join('')
        if (charLength(joinedStates) > 1) {
          contentStrings.push(joinedStates)
        }
        switches.push(states)
      }
      if (switches.length > 0) {
        entry.switches = switches
      }
    }

    if (rawSchema.pageSize !== undefined) {
      entry.pageSize = assertBoundedInt(
        rawSchema.pageSize,
        'schema.pageSize',
        SCHEME_PAGE_SIZE_MIN,
        SCHEME_PAGE_SIZE_MAX,
      )
    }

    if (rawSchema.reverseLookup !== undefined) {
      if (
        !Array.isArray(rawSchema.reverseLookup) ||
        rawSchema.reverseLookup.length > SCHEME_MAX_REVERSE_LOOKUP
      ) {
        throw new MarketError('schema.reverseLookup 格式或数量无效', 400, 'invalid')
      }
      const reverseLookup: string[] = []
      for (const item of rawSchema.reverseLookup) {
        reverseLookup.push(
          cleanTextField(
            item,
            'schema.reverseLookup',
            1,
            SCHEME_REVERSE_LOOKUP_MAX_CHARS,
            contentStrings,
          ),
        )
      }
      if (reverseLookup.length > 0) {
        entry.reverseLookup = reverseLookup
      }
    }

    if (rawSchema.dependencies !== undefined) {
      if (
        !Array.isArray(rawSchema.dependencies) ||
        rawSchema.dependencies.length > SCHEME_MAX_DEPENDENCIES
      ) {
        throw new MarketError('schema.dependencies 格式或数量无效', 400, 'invalid')
      }
      const dependencies: string[] = []
      for (const dep of rawSchema.dependencies) {
        if (typeof dep !== 'string' || !SCHEME_ID_PATTERN.test(dep)) {
          throw new MarketError('schema.dependencies 包含无效的方案 ID', 400, 'invalid')
        }
        if (dep.length > 1) {
          contentStrings.push(dep)
        }
        dependencies.push(dep)
      }
      if (dependencies.length > 0) {
        entry.dependencies = dependencies
      }
    }

    normalizedSchemas.push(entry)
  }

  const entryCount = assertBoundedInt(
    parsedUnknown.entryCount,
    'entryCount',
    0,
    SCHEME_MAX_ENTRY_COUNT,
  )

  if (typeof parsedUnknown.hasScripts !== 'boolean') {
    throw new MarketError('hasScripts 必须是布尔值', 400, 'invalid')
  }
  const hasScripts = parsedUnknown.hasScripts

  if (!Array.isArray(parsedUnknown.files) || parsedUnknown.files.length > SCHEME_MAX_FILES) {
    throw new MarketError('files 格式或数量无效', 400, 'invalid')
  }
  const normalizedFiles: MarketSchemeFileEntry[] = []
  for (const rawFile of parsedUnknown.files) {
    if (!isPlainObject(rawFile)) {
      throw new MarketError('files 条目必须是对象', 400, 'invalid')
    }
    assertOnlyAllowedKeys(rawFile, ALLOWED_FILE_ENTRY_KEYS)
    const fileName = cleanTextField(
      rawFile.name,
      'files.name',
      1,
      SCHEME_FILE_NAME_MAX_CHARS,
      contentStrings,
    )
    const pathParts = fileName.split(/[/\\]+/).filter((part) => part.length > 0)
    for (const part of pathParts) {
      if (charLength(part) > 1) {
        contentStrings.push(part)
      }
    }
    if (pathParts.length > 1) {
      const collapsedPath = pathParts.join('')
      if (charLength(collapsedPath) > 1) {
        contentStrings.push(collapsedPath)
      }
    }
    const fileSize = assertBoundedInt(rawFile.size, 'files.size', 0, SCHEME_MAX_TOTAL_BYTES)
    normalizedFiles.push({ name: fileName, size: fileSize })
  }

  const fileCount = assertBoundedInt(
    parsedUnknown.fileCount,
    'fileCount',
    0,
    SCHEME_MAX_FILE_COUNT,
  )
  if (normalizedFiles.length > fileCount) {
    throw new MarketError('files 数量不能大于 fileCount', 400, 'invalid')
  }

  const totalBytes = assertBoundedInt(
    parsedUnknown.totalBytes,
    'totalBytes',
    0,
    SCHEME_MAX_TOTAL_BYTES,
  )

  const info: MarketSchemeInfo = {
    version: MARKET_SCHEME_INFO_VERSION,
    schemas: normalizedSchemas,
    entryCount,
    hasScripts,
    files: normalizedFiles,
    fileCount,
    totalBytes,
  }

  const content = JSON.stringify(info)
  if (Buffer.byteLength(content, 'utf8') > MARKET_SCHEME_MAX_INFO_BYTES) {
    throw new MarketError('方案信息超过大小限制', 413, 'too_large')
  }

  return {
    content,
    info,
    schemeSummary: extractSchemeSummary(info),
    contentStrings,
  }
}

export function validateAndNormalizeSchemeUpload(rawBody: unknown): ValidatedMarketSchemeUpload {
  if (!isPlainObject(rawBody)) {
    throw new MarketError('请求格式错误', 400, 'invalid')
  }
  assertOnlyAllowedKeys(rawBody, ALLOWED_SCHEME_UPLOAD_KEYS)

  if (rawBody.kind !== 'scheme') {
    throw new MarketError('类型无效', 400, 'invalid')
  }

  const rawPackageId = rawBody.packageId
  if (typeof rawPackageId !== 'string' || !ITEM_ID_PATTERN.test(rawPackageId)) {
    throw new MarketError('缺少有效的 packageId', 400, 'invalid')
  }

  const name = validateAndCleanName(rawBody.name)
  const description = validateAndCleanDescription(rawBody.description)
  const source = validateAndCleanSchemeSource(rawBody.source)
  const { content, schemeSummary, contentStrings } = validateAndNormalizeSchemeInfo(rawBody.content)

  if (containsBlockedSafetyTerm(name)) {
    throw new MarketError('名称包含不合规内容，请修改后重试', 422, 'text_rejected')
  }
  if (description.length > 0 && containsBlockedSafetyTerm(description)) {
    throw new MarketError('介绍包含不合规内容，请修改后重试', 422, 'text_rejected')
  }
  if (containsBlockedSafetyTerm(source)) {
    throw new MarketError('来源包含不合规内容，请修改后重试', 422, 'text_rejected')
  }
  for (const text of contentStrings) {
    if (containsBlockedSafetyTerm(text)) {
      throw new MarketError('内容包含不合规文本，请修改后重试', 422, 'text_rejected')
    }
  }

  return {
    kind: 'scheme',
    name,
    description,
    source,
    packageId: rawPackageId,
    formatVersion: MARKET_SCHEME_INFO_VERSION,
    content,
    schemeSummary,
  }
}

const MAX_FILE_SYNC_ATTEMPTS = 5
const storageKeyLocks = new Map<string, Promise<unknown>>()

export async function withStorageKeyLock<T>(
  storageKey: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = storageKeyLocks.get(storageKey) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = prev.then(() => gate)
  storageKeyLocks.set(storageKey, tail)
  await prev
  try {
    return await fn()
  } finally {
    release()
    if (storageKeyLocks.get(storageKey) === tail) {
      storageKeyLocks.delete(storageKey)
    }
  }
}

export async function withStorageKeysLock<T>(
  storageKeys: readonly string[],
  fn: () => Promise<T>,
): Promise<T> {
  const sorted = [...new Set(storageKeys)].sort()
  const acquire = (index: number): Promise<T> => {
    if (index >= sorted.length) return fn()
    return withStorageKeyLock(sorted[index], () => acquire(index + 1))
  }
  return await acquire(0)
}

async function unpublishObjectIgnoreNotFound(storageKey: string): Promise<void> {
  try {
    await unpublishObject(storageKey)
  } catch (error) {
    if (isObjectNotFoundError(error)) {
      return
    }
    throw error
  }
}

export type MarketStoredAssetKind = 'file' | 'picture'

export interface MarketStoredAsset {
  kind: MarketStoredAssetKind
  id: string
  keys: readonly string[]
}

interface ItemAssetsTarget {
  status: MarketItemStatus
  fileId: string | null
  pictureIds: string[]
  assets: MarketStoredAsset[]
}

async function findAssetLinkState(
  kind: MarketStoredAssetKind,
  id: string,
): Promise<{ itemId: string | null; userId: number | null } | null> {
  if (kind === 'file') {
    return await prisma.marketFile.findUnique({ where: { id }, select: { itemId: true, userId: true } })
  }
  return await prisma.marketPicture.findUnique({ where: { id }, select: { itemId: true, userId: true } })
}

async function updateUnlinkedAsset(
  kind: MarketStoredAssetKind,
  id: string,
  data: { inPublic?: boolean; userId?: null },
): Promise<void> {
  if (kind === 'file') {
    await prisma.marketFile.updateMany({ where: { id, itemId: null }, data })
  } else {
    await prisma.marketPicture.updateMany({ where: { id, itemId: null, userId: null }, data })
  }
}

async function markAssetInPublic(kind: MarketStoredAssetKind, id: string): Promise<void> {
  if (kind === 'file') {
    await prisma.marketFile.updateMany({ where: { id }, data: { inPublic: true } })
  } else {
    await prisma.marketPicture.updateMany({ where: { id }, data: { inPublic: true } })
  }
}

async function clearLinkedAssetInPublic(
  kind: MarketStoredAssetKind,
  id: string,
  itemId: string,
): Promise<void> {
  if (kind === 'file') {
    await prisma.marketFile.updateMany({ where: { id, itemId }, data: { inPublic: false } })
  } else {
    await prisma.marketPicture.updateMany({ where: { id, itemId }, data: { inPublic: false } })
  }
}

async function deleteUnlinkedAssetRow(kind: MarketStoredAssetKind, id: string): Promise<void> {
  if (kind === 'file') {
    await prisma.marketFile.deleteMany({ where: { id, itemId: null } })
  } else {
    await prisma.marketPicture.deleteMany({ where: { id, itemId: null } })
  }
}

async function readItemAssetsTarget(itemId: string): Promise<ItemAssetsTarget | null> {
  return await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
      const [item] = await tx.$queryRaw<Array<{ id: string; status: MarketItemStatus }>>`
        SELECT id, status
        FROM "market_items"
        WHERE id = ${itemId}
        FOR UPDATE
      `
      if (!item) return null
      const file = await tx.marketFile.findUnique({
        where: { itemId },
        select: { id: true, storageKey: true },
      })
      const pictures = await tx.marketPicture.findMany({
        where: { itemId },
        orderBy: [{ createAt: 'asc' }, { id: 'asc' }],
        select: { id: true, storageKey: true, previewKey: true },
      })
      const assets: MarketStoredAsset[] = []
      if (file) {
        assets.push({ kind: 'file', id: file.id, keys: [file.storageKey] })
      }
      for (const pic of pictures) {
        assets.push({ kind: 'picture', id: pic.id, keys: [pic.storageKey, pic.previewKey] })
      }
      return {
        status: item.status,
        fileId: file?.id ?? null,
        pictureIds: pictures.map((p) => p.id),
        assets,
      }
    },
    { timeout: 10_000 },
  )
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

/**
 * Deletes an unlinked market_files or market_pictures row and all of its objects
 * from both buckets under the storage key locks.
 */
export async function deleteUnlinkedMarketAsset(
  kind: MarketStoredAssetKind,
  assetId: string,
  storageKeys: readonly string[],
): Promise<boolean> {
  if (!isObjectStorageConfigured()) return false
  let deleted = false
  await withStorageKeysLock(storageKeys, async () => {
    const current = await findAssetLinkState(kind, assetId)
    if (!current || current.itemId !== null) {
      return
    }
    for (const key of storageKeys) {
      await deleteObject(key)
    }
    await deleteUnlinkedAssetRow(kind, assetId)
    deleted = true
  })
  return deleted
}

/**
 * Ensures an unlinked market_files or deleted-item market_pictures row is not left in the public CDN bucket.
 * Linkable user pictures (itemId IS NULL and userId set) are left alone until they expire.
 * Never holds a DB lock across the store call; if the row was concurrently linked
 * to an item while unpublishing, re-syncs that item afterwards.
 */
export async function demoteUnlinkedMarketAsset(
  kind: MarketStoredAssetKind,
  assetId: string,
  storageKeys: readonly string[],
  options: { detachUser: boolean; keepInPublic?: boolean },
): Promise<boolean> {
  if (!isObjectStorageConfigured()) {
    await updateUnlinkedAsset(kind, assetId, {
      inPublic: true,
      ...(options.detachUser ? { userId: null } : {}),
    })
    return false
  }

  let linkedItemId: string | null = null
  let demoted = false
  try {
    await withStorageKeysLock(storageKeys, async () => {
      const current = await findAssetLinkState(kind, assetId)
      if (!current || current.itemId !== null) {
        return
      }
      if (kind === 'picture' && current.userId !== null) {
        return
      }
      if (options.detachUser) {
        await updateUnlinkedAsset(kind, assetId, { userId: null })
      }
      for (const key of storageKeys) {
        await unpublishObjectIgnoreNotFound(key)
      }
      const after = await findAssetLinkState(kind, assetId)
      if (after?.itemId) {
        linkedItemId = after.itemId
      } else {
        await updateUnlinkedAsset(kind, assetId, {
          inPublic: options.keepInPublic ? true : false,
        })
        demoted = true
      }
    })
  } catch (error) {
    console.error(`[market] failed to demote unlinked ${kind} from public CDN:`, assetId, error)
    // Mark inPublic=true so prioritized GC removes it as soon as the store recovers.
    await updateUnlinkedAsset(kind, assetId, {
      inPublic: true,
      ...(options.detachUser ? { userId: null } : {}),
    }).catch(() => {})
    return false
  }

  if (linkedItemId) {
    try {
      await syncMarketItemFileLocation(linkedItemId)
    } catch (error) {
      console.error('[market] post-demote sync failed for item:', linkedItemId, error)
    }
  }
  return demoted
}

export async function demoteUnlinkedMarketFile(
  fileId: string,
  storageKey: string,
  options: { detachUser: boolean; keepInPublic?: boolean },
): Promise<boolean> {
  return await demoteUnlinkedMarketAsset('file', fileId, [storageKey], options)
}

export async function demoteUnlinkedMarketPicture(
  pictureId: string,
  storageKey: string,
  previewKey: string,
  options: { detachUser: boolean; keepInPublic?: boolean },
): Promise<boolean> {
  return await demoteUnlinkedMarketAsset('picture', pictureId, [storageKey, previewKey], options)
}

/**
 * Converges the object store location of an item's current file and pictures with what the DB says:
 * PUBLISHED -> public CDN, HIDDEN -> private BUCKET.
 * Reads state under a short FOR UPDATE lock, performs store moves with no DB lock held,
 * and re-verifies under the row lock (repeating a bounded number of times on concurrent changes).
 */
export async function syncMarketItemFileLocation(
  itemId: string,
  options?: { keepInPublic?: boolean },
): Promise<void> {
  assertObjectStorageAvailable()

  for (let attempt = 0; attempt < MAX_FILE_SYNC_ATTEMPTS; attempt++) {
    const target = await readItemAssetsTarget(itemId)
    if (!target || target.assets.length === 0) {
      return
    }

    const { status, fileId, pictureIds, assets } = target
    let objectMissing = false
    let storeError: unknown = null
    const touchedAssets: MarketStoredAsset[] = []

    for (const asset of assets) {
      await withStorageKeysLock(asset.keys, async () => {
        // The status may have changed while waiting for the lock: never act on the old one.
        const current = await prisma.marketItem.findUnique({
          where: { id: itemId },
          select: { status: true },
        })
        if (current?.status !== status) return
        if (status === 'PUBLISHED') {
          await markAssetInPublic(asset.kind, asset.id)
          touchedAssets.push(asset)
          for (const key of asset.keys) {
            try {
              await publishObject(key)
            } catch (error) {
              if (isObjectNotFoundError(error)) {
                objectMissing = true
                return
              }
              storeError = error
              return
            }
          }
        } else {
          let unpublished = true
          for (const key of asset.keys) {
            try {
              await unpublishObject(key)
            } catch (error) {
              if (isObjectNotFoundError(error)) {
                // Object is absent from both BUCKET and CDN (already not public); log and converge.
                console.error(
                  `[market] missing ${asset.kind} object while unpublishing hidden item:`,
                  itemId,
                  asset.id,
                  key,
                )
                continue
              }
              storeError = error
              unpublished = false
            }
          }
          // inPublic only changes under the key lock, so a later publish always wins the flag
          // and garbage collection still finds the object.
          if (unpublished && !options?.keepInPublic) {
            await clearLinkedAssetInPublic(asset.kind, asset.id, itemId)
          }
        }
      })
      if (status === 'PUBLISHED' && (storeError || objectMissing)) {
        break
      }
    }

    const after = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
        const [item] = await tx.$queryRaw<Array<{ id: string; status: MarketItemStatus }>>`
          SELECT id, status
          FROM "market_items"
          WHERE id = ${itemId}
          FOR UPDATE
        `
        if (!item) return null
        const file = await tx.marketFile.findUnique({
          where: { itemId },
          select: { id: true },
        })
        const pictures = await tx.marketPicture.findMany({
          where: { itemId },
          orderBy: [{ createAt: 'asc' }, { id: 'asc' }],
          select: { id: true },
        })
        const currentPictureIds = pictures.map((p) => p.id)
        if (
          item.status === status &&
          (file?.id ?? null) === fileId &&
          sameStringList(currentPictureIds, pictureIds)
        ) {
          return { matched: true as const }
        }
        return { matched: false as const }
      },
      { timeout: 10_000 },
    )

    if (after?.matched) {
      if (storeError) {
        throw storeError
      }
      if (objectMissing) {
        throw new MarketError('文件不存在，请稍后重试', 503, 'unavailable')
      }
      return
    }

    // DB changed while store calls were in flight (even if a call timed out after working!).
    // Pull any now-unlinked published assets off public CDN immediately.
    if (status === 'PUBLISHED') {
      for (const asset of touchedAssets) {
        await demoteUnlinkedMarketAsset(asset.kind, asset.id, asset.keys, { detachUser: false })
      }
    }

    if (!after) {
      return
    }
    // Otherwise status or asset links changed on the still-existing item -> loop and converge!
  }

  throw new MarketError('条目状态正在变更，请稍后重试', 503, 'unavailable')
}

export async function collectMarketFileGarbage(): Promise<void> {
  if (!isObjectStorageConfigured()) return
  try {
    // R1: converge HIDDEN items whose file or any picture is still marked inPublic
    // (failed hide, crash-mid-show, or late publish finishing CDN.put after a client timeout).
    const staleHiddenItems = await prisma.$queryRaw<Array<{ itemId: string }>>`
      SELECT mi.id AS "itemId"
      FROM "market_items" mi
      WHERE mi.status = 'HIDDEN'
        AND (
          EXISTS (
            SELECT 1 FROM "market_files" mf
            WHERE mf."itemId" = mi.id AND mf."inPublic" = true
          )
          OR EXISTS (
            SELECT 1 FROM "market_pictures" mp
            WHERE mp."itemId" = mi.id AND mp."inPublic" = true
          )
        )
      ORDER BY mi."createAt" ASC, mi.id ASC
      LIMIT ${MARKET_GARBAGE_BATCH_LIMIT}
    `
    for (const row of staleHiddenItems) {
      try {
        await syncMarketItemFileLocation(row.itemId)
      } catch (error) {
        console.error('[market] hidden item file convergence failed:', row.itemId, error)
      }
    }

    const fileCandidates = await prisma.$queryRaw<
      Array<{
        id: string
        userId: number | null
        storageKey: string
        inPublic: boolean
        ageMs: number
      }>
    >`
      SELECT id, "userId", "storageKey", "inPublic",
             (EXTRACT(EPOCH FROM ((clock_timestamp() AT TIME ZONE 'UTC') - "createAt")) * 1000)::double precision AS "ageMs"
      FROM "market_files"
      WHERE "itemId" IS NULL
        AND (
          "inPublic" = true
          OR "createAt" <= (clock_timestamp() AT TIME ZONE 'UTC') - (${PACKAGE_UPLOAD_RETENTION_MS} * INTERVAL '1 millisecond')
        )
      ORDER BY "inPublic" DESC, "createAt" ASC, id ASC
      LIMIT ${MARKET_GARBAGE_BATCH_LIMIT}
    `
    for (const row of fileCandidates) {
      try {
        // S-2: for any scheme upload younger than the upload token retention window (regardless of
        // whether userId was detached by DELETE), only remove the public CDN copy and keep the
        // master copy + DB row in BUCKET until the 600s PUT token has expired so replay stays 409.
        const isFreshSchemeUpload =
          row.inPublic &&
          row.storageKey.startsWith('market/schemes/') &&
          row.ageMs < PACKAGE_UPLOAD_RETENTION_MS
        if (isFreshSchemeUpload) {
          await demoteUnlinkedMarketFile(row.id, row.storageKey, { detachUser: false })
          continue
        }
        await deleteUnlinkedMarketAsset('file', row.id, [row.storageKey])
      } catch (error) {
        console.error('[market] garbage collection failed for file:', row.id, error)
      }
    }

    // Clean up unlinked pictures that belong to no user and may be on CDN (deleted item/user),
    // or any unlinked picture (including staging and unused user uploads) older than 60 minutes.
    const pictureCandidates = await prisma.$queryRaw<
      Array<{
        id: string
        storageKey: string
        previewKey: string
      }>
    >`
      SELECT id, "storageKey", "previewKey"
      FROM "market_pictures"
      WHERE "itemId" IS NULL
        AND (
          ("userId" IS NULL AND "inPublic" = true)
          OR "createAt" <= (clock_timestamp() AT TIME ZONE 'UTC') - (${MARKET_PICTURE_ORPHAN_RETENTION_MS} * INTERVAL '1 millisecond')
        )
      ORDER BY "inPublic" DESC, "createAt" ASC, id ASC
      LIMIT ${MARKET_GARBAGE_BATCH_LIMIT}
    `
    for (const row of pictureCandidates) {
      try {
        await deleteUnlinkedMarketAsset('picture', row.id, [row.storageKey, row.previewKey])
      } catch (error) {
        console.error('[market] garbage collection failed for picture:', row.id, error)
      }
    }
  } catch (error) {
    console.error('[market] garbage collection query failed:', error)
  }
}

export async function createMarketPackage(request: Request): Promise<{
  packageId: string
  uploadUrl: string
  headers: Record<string, string>
}> {
  const session = await requireMarketSession()
  assertObjectStorageAvailable()

  const rate = await consumeRateLimit(`market:package:user:${session.id}`, {
    limit: MARKET_PACKAGE_RATE_LIMIT,
    windowMs: MARKET_PACKAGE_RATE_WINDOW_MS,
  })
  if (!rate.allowed) {
    const retryAfterSeconds = Math.max(1, Math.ceil(rate.retryAfterMs / 1000))
    throw new MarketError('上传过于频繁，请稍后再试', 429, 'rate_limited', retryAfterSeconds)
  }

  const rawBody = await readLimitedJson(request, MARKET_PACKAGE_MAX_REQUEST_BYTES)
  if (!isPlainObject(rawBody)) {
    throw new MarketError('请求格式错误', 400, 'invalid')
  }
  assertOnlyAllowedKeys(rawBody, ALLOWED_PACKAGE_KEYS)

  const { size, sha256 } = rawBody
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1) {
    throw new MarketError('文件大小无效', 400, 'invalid')
  }
  if (size > MARKET_SCHEME_MAX_PACKAGE_BYTES) {
    throw new MarketError('方案包超过 30 MB 大小限制', 413, 'too_large')
  }
  if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)) {
    throw new MarketError('文件校验和格式无效', 400, 'invalid')
  }
  const normalizedSha256 = sha256.toLowerCase()

  const result = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
      await tx.$executeRaw`SET LOCAL statement_timeout = '10s'`
      await tx.$queryRaw`SELECT id FROM "users" WHERE id = ${session.id} FOR UPDATE`

      const totalCount = await tx.marketItem.count({
        where: { userId: session.id, status: 'PUBLISHED' },
      })
      const schemeCount = await tx.marketItem.count({
        where: { userId: session.id, kind: 'scheme', status: 'PUBLISHED' },
      })
      const openUploadRows = await tx.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*)::bigint AS count
        FROM "market_files"
        WHERE "userId" = ${session.id}
          AND "itemId" IS NULL
          AND "storageKey" LIKE 'market/schemes/%'
          AND "createAt" > (clock_timestamp() AT TIME ZONE 'UTC') - (${MARKET_PACKAGE_LINK_MAX_AGE_MS} * INTERVAL '1 millisecond')
      `

      if (totalCount >= MARKET_ITEM_LIMIT) {
        throw new MarketError(`每位用户最多分享 ${MARKET_ITEM_LIMIT} 个条目`, 409, 'limit_reached')
      }
      if (schemeCount >= MARKET_SCHEME_LIMIT) {
        throw new MarketError(`每位用户最多分享 ${MARKET_SCHEME_LIMIT} 个方案`, 409, 'limit_reached')
      }
      const openUploads = Number(openUploadRows[0]?.count ?? 0)
      if (openUploads >= MARKET_SCHEME_OPEN_UPLOAD_LIMIT) {
        throw new MarketError(
          `同时上传中的方案包不能超过 ${MARKET_SCHEME_OPEN_UPLOAD_LIMIT} 个，请稍后再试`,
          409,
          'limit_reached',
        )
      }

      const packageId = generateMarketItemId()
      const storageKey = `market/schemes/${randomUUID()}.zip`
      const upload = presignPut(storageKey, { contentLength: size, sha256: normalizedSha256 })

      await tx.marketFile.create({
        data: {
          id: packageId,
          userId: session.id,
          itemId: null,
          size,
          sha256: normalizedSha256,
          storageKey,
          createAt: new Date(),
        },
      })

      return {
        packageId,
        uploadUrl: upload.url,
        headers: upload.headers,
      }
    },
    { timeout: 10_000 },
  )

  await collectMarketFileGarbage()
  return result
}

interface PackageFileRow {
  id: string
  userId: number | null
  itemId: string | null
  size: number
  sha256: string
  storageKey: string
  inPublic: boolean
  ageMs: number
}

export async function createMarketSchemeItem(
  userId: number,
  rawBody: Record<string, unknown>,
): Promise<{ item: OwnMarketItem; created: boolean }> {
  const validated = validateAndNormalizeSchemeUpload(rawBody)

  const [fileRow] = await prisma.$queryRaw<PackageFileRow[]>`
    SELECT id, "userId", "itemId", size, sha256, "storageKey", "inPublic",
           (EXTRACT(EPOCH FROM ((clock_timestamp() AT TIME ZONE 'UTC') - "createAt")) * 1000)::double precision AS "ageMs"
    FROM "market_files"
    WHERE id = ${validated.packageId}
  `

  if (
    !fileRow ||
    fileRow.userId !== userId ||
    !fileRow.storageKey.startsWith('market/schemes/')
  ) {
    throw new MarketError('方案包不存在', 404, 'not_found')
  }

  // Idempotent retry: already linked or same file already shared by this user.
  const existingBeforePublish = await prisma.marketItem.findUnique({
    where: {
      userId_kind_contentHash: {
        userId,
        kind: 'scheme',
        contentHash: fileRow.sha256,
      },
    },
    select: MARKET_ITEM_META_SELECT,
  })
  if (existingBeforePublish) {
    await collectMarketFileGarbage()
    return { item: toOwnItem(existingBeforePublish), created: false }
  }

  if (fileRow.itemId !== null) {
    throw new MarketError('方案包已被使用', 400, 'invalid')
  }

  if (fileRow.ageMs >= MARKET_PACKAGE_LINK_MAX_AGE_MS) {
    throw new MarketError('上传凭证已过期，请重新上传', 400, 'invalid')
  }

  // Pre-check item/scheme limits before touching object storage (M5).
  const preTotalCount = await prisma.marketItem.count({
    where: { userId, status: 'PUBLISHED' },
  })
  if (preTotalCount >= MARKET_ITEM_LIMIT) {
    throw new MarketError(`每位用户最多分享 ${MARKET_ITEM_LIMIT} 个条目`, 409, 'limit_reached')
  }
  const preSchemeCount = await prisma.marketItem.count({
    where: { userId, kind: 'scheme', status: 'PUBLISHED' },
  })
  if (preSchemeCount >= MARKET_SCHEME_LIMIT) {
    throw new MarketError(`每位用户最多分享 ${MARKET_SCHEME_LIMIT} 个方案`, 409, 'limit_reached')
  }

  // Verify the uploaded ZIP in storage (BUCKET or CDN fallback) before publishing (no DB lock held).
  let head: { size: number; sha256: string } | null
  try {
    head = await headObject(fileRow.storageKey)
  } catch (error) {
    console.error('[market] headObject failed for scheme package:', fileRow.id, error)
    throw new MarketError('文件存储服务暂不可用，请稍后重试', 503, 'unavailable')
  }

  if (!head) {
    // Another concurrent POST /items with the same packageId may have just published and be committing.
    const concurrentExisting = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
        await tx.$queryRaw`SELECT id FROM "users" WHERE id = ${userId} FOR UPDATE`
        return await tx.marketItem.findUnique({
          where: {
            userId_kind_contentHash: {
              userId,
              kind: 'scheme',
              contentHash: fileRow.sha256,
            },
          },
          select: MARKET_ITEM_META_SELECT,
        })
      },
      { timeout: 10_000 },
    )
    if (concurrentExisting) {
      await collectMarketFileGarbage()
      return { item: toOwnItem(concurrentExisting), created: false }
    }
    throw new MarketError('方案包文件尚未上传，请先上传文件', 400, 'invalid')
  }

  if (head.size !== fileRow.size || head.sha256 !== fileRow.sha256) {
    throw new MarketError('方案包大小或校验和不匹配，请重新上传', 400, 'invalid')
  }

  // Copy from private bucket to public CDN before entering the DB transaction (30s timeout).
  // Keep inPublic=false while this request is in flight so concurrent GC never touches it;
  // commit sets inPublic=true (with itemId), and any publish failure/timeout runs best-effort
  // demote while keeping inPublic=true so the next GC pass cleans any late-finishing CDN.put (R2).
  try {
    await withStorageKeyLock(fileRow.storageKey, async () => {
      await publishObject(fileRow.storageKey)
    })
  } catch (error) {
    console.error('[market] publishObject failed for scheme package:', fileRow.id, error)
    await demoteUnlinkedMarketFile(fileRow.id, fileRow.storageKey, {
      detachUser: false,
      keepInPublic: true,
    })
    throw new MarketError('文件发布失败，请稍后重试', 503, 'unavailable')
  }

  let result: { item: OwnMarketItem; created: boolean }
  try {
    result = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
        await tx.$executeRaw`SET LOCAL statement_timeout = '10s'`
        await tx.$queryRaw`SELECT id FROM "users" WHERE id = ${userId} FOR UPDATE`

        const [lockedFile] = await tx.$queryRaw<PackageFileRow[]>`
          SELECT id, "userId", "itemId", size, sha256, "storageKey", "inPublic",
                 (EXTRACT(EPOCH FROM ((clock_timestamp() AT TIME ZONE 'UTC') - "createAt")) * 1000)::double precision AS "ageMs"
          FROM "market_files"
          WHERE id = ${validated.packageId}
          FOR UPDATE
        `

        const existing = await tx.marketItem.findUnique({
          where: {
            userId_kind_contentHash: {
              userId,
              kind: 'scheme',
              contentHash: fileRow.sha256,
            },
          },
          select: MARKET_ITEM_META_SELECT,
        })
        if (existing) {
          return { item: toOwnItem(existing), created: false }
        }

        if (!lockedFile || lockedFile.userId !== userId || lockedFile.itemId !== null) {
          throw new MarketError('方案包已被使用或不存在', 400, 'invalid')
        }

        // Re-check age inside the committing transaction against DB clock_timestamp().
        // Combined with statement_timeout=10s, commit completes strictly before 610s,
        // leaving a 50s disjoint gap before garbage collection becomes eligible at 660s.
        if (lockedFile.ageMs >= MARKET_PACKAGE_LINK_MAX_AGE_MS) {
          throw new MarketError('上传凭证已过期，请重新上传', 400, 'invalid')
        }

        const totalCount = await tx.marketItem.count({
          where: { userId, status: 'PUBLISHED' },
        })
        if (totalCount >= MARKET_ITEM_LIMIT) {
          throw new MarketError(`每位用户最多分享 ${MARKET_ITEM_LIMIT} 个条目`, 409, 'limit_reached')
        }
        const schemeCount = await tx.marketItem.count({
          where: { userId, kind: 'scheme', status: 'PUBLISHED' },
        })
        if (schemeCount >= MARKET_SCHEME_LIMIT) {
          throw new MarketError(`每位用户最多分享 ${MARKET_SCHEME_LIMIT} 个方案`, 409, 'limit_reached')
        }

        const now = new Date()
        const itemId = generateMarketItemId()
        await tx.marketItem.create({
          data: {
            id: itemId,
            userId,
            kind: 'scheme',
            name: validated.name,
            description: validated.description,
            source: validated.source,
            schemeMeta: validated.schemeSummary as unknown as Prisma.InputJsonValue,
            formatVersion: validated.formatVersion,
            content: validated.content,
            contentHash: lockedFile.sha256,
            contentBytes: lockedFile.size,
            status: 'PUBLISHED',
            createAt: now,
            publishedAt: now,
          },
        })
        await tx.marketFile.update({
          where: { id: lockedFile.id },
          data: { itemId, inPublic: true },
        })

        const created = await tx.marketItem.findUniqueOrThrow({
          where: { id: itemId },
          select: MARKET_ITEM_META_SELECT,
        })
        return { item: toOwnItem(created), created: true }
      },
      { timeout: 10_000 },
    )
  } catch (error) {
    // Transaction rolled back (limit reached, expired, P2002, etc.): pull unlinked file out of CDN.
    await demoteUnlinkedMarketFile(fileRow.id, fileRow.storageKey, { detachUser: false })
    throw error
  }

  if (!result.created) {
    // Second request with a distinct packageId sharing the same sha256 leaves fileRow unlinked: demote it.
    await demoteUnlinkedMarketFile(fileRow.id, fileRow.storageKey, { detachUser: false })
  } else {
    // Ensure the committed item's file is in CDN even if a concurrent failed attempt demoted it in between.
    await syncMarketItemFileLocation(result.item.id).catch((err) => {
      console.error('[market] post-create scheme sync failed:', result.item.id, err)
    })
  }

  await collectMarketFileGarbage()
  return { item: result.item, created: result.created }
}
