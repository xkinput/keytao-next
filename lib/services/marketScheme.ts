import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { readLimitedJson } from '@/lib/limitedJsonBody'
import {
  deleteObject,
  headObject,
  isObjectStorageConfigured,
  PRESIGN_EXPIRY_SECONDS,
  presignPut,
  publishObject,
} from '@/lib/objectStorage'
import { PACKAGE_UPLOAD_RETENTION_MS } from '@/lib/schemeSync'
import { containsBlockedSafetyTerm } from '@/lib/services/aiPredictSafety'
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

export async function collectMarketFileGarbage(): Promise<void> {
  if (!isObjectStorageConfigured()) return
  try {
    const expired = await prisma.$queryRaw<Array<{ id: string; storageKey: string }>>`
      SELECT id, "storageKey"
      FROM "market_files"
      WHERE "itemId" IS NULL
        AND "createAt" <= (clock_timestamp() AT TIME ZONE 'UTC') - (${PACKAGE_UPLOAD_RETENTION_MS} * INTERVAL '1 millisecond')
      ORDER BY "createAt" ASC, id ASC
      LIMIT ${MARKET_GARBAGE_BATCH_LIMIT}
    `
    for (const row of expired) {
      try {
        await deleteObject(row.storageKey)
        await prisma.marketFile.deleteMany({
          where: { id: row.id, itemId: null },
        })
      } catch (error) {
        console.error('[market] garbage collection failed for file:', row.id, error)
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

      const [totalCount, schemeCount, openUploadRows] = await Promise.all([
        tx.marketItem.count({
          where: { userId: session.id, status: 'PUBLISHED' },
        }),
        tx.marketItem.count({
          where: { userId: session.id, kind: 'scheme', status: 'PUBLISHED' },
        }),
        tx.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*)::bigint AS count
          FROM "market_files"
          WHERE "userId" = ${session.id}
            AND "itemId" IS NULL
            AND "storageKey" LIKE 'market/schemes/%'
            AND "createAt" > (clock_timestamp() AT TIME ZONE 'UTC') - (${MARKET_PACKAGE_LINK_MAX_AGE_MS} * INTERVAL '1 millisecond')
        `,
      ])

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
  ageMs: number
}

export async function createMarketSchemeItem(
  userId: number,
  rawBody: Record<string, unknown>,
): Promise<{ item: OwnMarketItem; created: boolean }> {
  const validated = validateAndNormalizeSchemeUpload(rawBody)

  const [fileRow] = await prisma.$queryRaw<PackageFileRow[]>`
    SELECT id, "userId", "itemId", size, sha256, "storageKey",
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

  // Verify the uploaded ZIP in the private bucket before publishing (no DB lock held).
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

  // Move from private bucket to public CDN before entering the DB transaction (30s timeout).
  try {
    await publishObject(fileRow.storageKey)
  } catch (error) {
    console.error('[market] publishObject failed for scheme package:', fileRow.id, error)
    throw new MarketError('文件发布失败，请稍后重试', 503, 'unavailable')
  }

  const result = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
      await tx.$executeRaw`SET LOCAL statement_timeout = '10s'`
      await tx.$queryRaw`SELECT id FROM "users" WHERE id = ${userId} FOR UPDATE`

      const [lockedFile] = await tx.$queryRaw<PackageFileRow[]>`
        SELECT id, "userId", "itemId", size, sha256, "storageKey",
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

      const [totalCount, schemeCount] = await Promise.all([
        tx.marketItem.count({
          where: { userId, status: 'PUBLISHED' },
        }),
        tx.marketItem.count({
          where: { userId, kind: 'scheme', status: 'PUBLISHED' },
        }),
      ])
      if (totalCount >= MARKET_ITEM_LIMIT) {
        throw new MarketError(`每位用户最多分享 ${MARKET_ITEM_LIMIT} 个条目`, 409, 'limit_reached')
      }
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
        data: { itemId },
      })

      const created = await tx.marketItem.findUniqueOrThrow({
        where: { id: itemId },
        select: MARKET_ITEM_META_SELECT,
      })
      return { item: toOwnItem(created), created: true }
    },
    { timeout: 10_000 },
  )

  await collectMarketFileGarbage()
  return result
}
