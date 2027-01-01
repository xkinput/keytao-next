import { createHash, randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { readLimitedBytes, RequestBodyAbortedError } from '@/lib/limitedJsonBody'
import { marketFileUrl, putObject } from '@/lib/objectStorage'
import { prisma } from '@/lib/prisma'
import {
  generateMarketItemId,
  MarketError,
  requireMarketSession,
} from '@/lib/services/market'
import {
  assertObjectStorageAvailable,
  collectMarketFileGarbage,
  deleteUnlinkedMarketAsset,
  withStorageKeysLock,
} from '@/lib/services/marketScheme'
import { consumeRateLimit } from '@/lib/sharedRateLimit'

// Server resource safety: 3.5 GB RAM shared across 8 containers.
sharp.concurrency(1)
sharp.cache(false)

export const MARKET_PICTURE_MAX_BYTES = 1024 * 1024
export const MARKET_PICTURE_PREVIEW_MAX_BYTES = 256 * 1024
export const MARKET_PICTURE_MAX_SIDE = 1600
export const MARKET_PICTURE_MIN_SIDE = 16
export const MARKET_PICTURE_MAX_INPUT_PIXELS =
  MARKET_PICTURE_MAX_SIDE * MARKET_PICTURE_MAX_SIDE
export const MARKET_PICTURE_MAX_PER_THEME = 4
export const MARKET_PICTURE_PREVIEW_MAX_SIDE = 480
export const MARKET_PICTURE_PREVIEW_QUALITY = 72
export const MARKET_PICTURE_UPLOAD_RATE_LIMIT = 60
export const MARKET_PICTURE_UPLOAD_RATE_WINDOW_MS = 60 * 60 * 1000
export const MARKET_PICTURE_MAX_UNUSED_PER_USER = 12
export const MARKET_PICTURE_ORPHAN_RETENTION_MS = 60 * 60 * 1000
// Unused pictures may only be linked while strictly younger than 59 minutes, leaving
// a 50s disjoint safety gap (with 10s statement_timeout) before GC deletes at 60 minutes.
export const MARKET_PICTURE_LINK_MAX_AGE_MS = MARKET_PICTURE_ORPHAN_RETENTION_MS - 60_000
export const MARKET_PICTURE_BODY_TIMEOUT_MS = 30_000
export const MARKET_PICTURE_DECODE_QUEUE_MAX = 4

export type MarketPictureFormat = 'jpeg' | 'png'

export interface MarketPictureDto {
  id: string
  url?: string
  previewUrl?: string
  bytes: number
  width: number
  height: number
}

export interface DecodedMarketPicture {
  format: MarketPictureFormat
  width: number
  height: number
  previewFormat: MarketPictureFormat
  previewBytes: Buffer
  previewSha256: string
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const ASCII_CHUNK_TYPE_PATTERN = /^[A-Za-z]{4}$/
const PNG_ALLOWED_CHUNKS = new Set([
  'IHDR',
  'PLTE',
  'tRNS',
  'sRGB',
  'gAMA',
  'cHRM',
  'IDAT',
  'IEND',
])
const PNG_APNG_CHUNKS = new Set(['acTL', 'fcTL', 'fdAT'])
const PNG_TEXT_CHUNKS = new Set(['tEXt', 'zTXt', 'iTXt'])
const JPEG_ALLOWED_SEGMENT_MARKERS = new Set([
  0xe0, // APP0
  0xdb, // DQT
  0xc4, // DHT
  0xdd, // DRI
  0xc0, // SOF0
  0xda, // SOS
])

let decodeRunning = false
const decodeWaiters: Array<() => void> = []

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new MarketError('请求已取消', 499, 'aborted')
  }
}

/**
 * Serializes sharp image decodes to one at a time per process, with a short bounded
 * wait queue that fails fast with 503 when saturated and evicts aborted waiters immediately.
 */
export async function runQueuedPictureDecode<T>(
  fn: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  assertNotAborted(signal)

  if (decodeRunning) {
    if (decodeWaiters.length >= MARKET_PICTURE_DECODE_QUEUE_MAX) {
      throw new MarketError('图片处理队列已满，请稍后重试', 503, 'unavailable')
    }
    await new Promise<void>((resolve, reject) => {
      const waiter = () => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }
      const onAbort = () => {
        const idx = decodeWaiters.indexOf(waiter)
        if (idx >= 0) {
          decodeWaiters.splice(idx, 1)
        }
        reject(new MarketError('请求已取消', 499, 'aborted'))
      }
      decodeWaiters.push(waiter)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  } else {
    decodeRunning = true
  }

  try {
    assertNotAborted(signal)
    return await fn()
  } finally {
    const next = decodeWaiters.shift()
    if (next) {
      next()
    } else {
      decodeRunning = false
    }
  }
}

export function parsePictureContentType(header: string | null): MarketPictureFormat {
  if (!header) {
    throw new MarketError('仅支持 JPEG 或 PNG 图片', 400, 'invalid')
  }
  const mediaType = header.split(';', 1)[0].trim().toLowerCase()
  if (mediaType === 'image/jpeg') return 'jpeg'
  if (mediaType === 'image/png') return 'png'
  throw new MarketError('仅支持 JPEG 或 PNG 图片', 400, 'invalid')
}

function assertPictureSides(width: number, height: number): void {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < MARKET_PICTURE_MIN_SIDE ||
    height < MARKET_PICTURE_MIN_SIDE ||
    width > MARKET_PICTURE_MAX_SIDE ||
    height > MARKET_PICTURE_MAX_SIDE ||
    width * height > MARKET_PICTURE_MAX_INPUT_PIXELS
  ) {
    throw new MarketError(
      `图片尺寸须在 ${MARKET_PICTURE_MIN_SIDE}–${MARKET_PICTURE_MAX_SIDE} 像素之间`,
      400,
      'invalid',
    )
  }
}

function validatePngContainer(bytes: Buffer): { width: number; height: number } {
  if (bytes.byteLength < 8 + 12 + 13 + 12 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new MarketError('图片格式与声明不符', 400, 'invalid')
  }

  let offset = 8
  let seenIhdr = false
  let seenIdat = false
  let seenIend = false
  let width = 0
  let height = 0

  while (offset < bytes.byteLength) {
    if (offset + 12 > bytes.byteLength) {
      throw new MarketError('图片数据不完整', 400, 'invalid')
    }
    const length = bytes.readUInt32BE(offset)
    if (length > 0x7fffffff || offset + 12 + length > bytes.byteLength) {
      throw new MarketError('图片数据不完整', 400, 'invalid')
    }
    const chunkType = bytes.toString('ascii', offset + 4, offset + 8)
    if (!ASCII_CHUNK_TYPE_PATTERN.test(chunkType)) {
      throw new MarketError('图片格式无效', 400, 'invalid')
    }
    const dataStart = offset + 8
    const dataEnd = dataStart + length

    if (!seenIhdr) {
      if (chunkType !== 'IHDR' || length !== 13) {
        throw new MarketError('PNG 图片头无效', 400, 'invalid')
      }
      width = bytes.readUInt32BE(dataStart)
      height = bytes.readUInt32BE(dataStart + 4)
      assertPictureSides(width, height)
      seenIhdr = true
    } else if (chunkType === 'IHDR') {
      throw new MarketError('PNG 图片包含重复头信息', 400, 'invalid')
    }

    if (PNG_APNG_CHUNKS.has(chunkType)) {
      throw new MarketError('不支持动态 PNG 图片', 400, 'invalid')
    }

    if (chunkType === 'eXIf' || PNG_TEXT_CHUNKS.has(chunkType)) {
      throw new MarketError('图片不能包含 EXIF/XMP/IPTC 元数据或文本块', 400, 'invalid')
    }

    if (!PNG_ALLOWED_CHUNKS.has(chunkType)) {
      throw new MarketError('PNG 图片包含不受支持的数据块', 400, 'invalid')
    }

    if (chunkType === 'IDAT') {
      seenIdat = true
    }

    offset = dataEnd + 4

    if (chunkType === 'IEND') {
      if (length !== 0) {
        throw new MarketError('PNG 结束块无效', 400, 'invalid')
      }
      if (offset !== bytes.byteLength) {
        throw new MarketError('图片文件末尾包含多余数据', 400, 'invalid')
      }
      seenIend = true
      break
    }
  }

  if (!seenIhdr || !seenIdat || !seenIend) {
    throw new MarketError('图片数据不完整', 400, 'invalid')
  }

  return { width, height }
}

function isNonBaselineJpegSofMarker(marker: number): boolean {
  return (
    (marker >= 0xc1 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  )
}

function validateJpegContainer(bytes: Buffer): { width: number; height: number } {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new MarketError('图片格式与声明不符', 400, 'invalid')
  }

  let offset = 2
  let width = 0
  let height = 0
  let sofCount = 0
  let sofComponentIds: Set<number> | null = null
  let sosCount = 0
  let seenEoi = false

  while (offset < bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      throw new MarketError('JPEG 数据格式无效', 400, 'invalid')
    }
    while (offset < bytes.byteLength && bytes[offset] === 0xff) {
      offset++
    }
    if (offset >= bytes.byteLength) {
      throw new MarketError('图片数据不完整', 400, 'invalid')
    }

    const marker = bytes[offset++]
    if (marker === 0x00 || marker === 0xd8) {
      throw new MarketError('JPEG 标记无效', 400, 'invalid')
    }

    if (marker === 0xd9) {
      if (sofCount !== 1 || sosCount !== 1) {
        throw new MarketError('图片数据不完整', 400, 'invalid')
      }
      if (offset !== bytes.byteLength) {
        throw new MarketError('图片文件末尾包含多余数据', 400, 'invalid')
      }
      seenEoi = true
      break
    }

    // APP1 carries EXIF/XMP; APP13 carries Photoshop/IPTC.
    if (marker === 0xe1 || marker === 0xed) {
      throw new MarketError('图片不能包含 EXIF/XMP/IPTC 元数据', 400, 'invalid')
    }

    // Windows and Linux keyboards only draw baseline sequential JPEG (SOF0).
    if (isNonBaselineJpegSofMarker(marker)) {
      throw new MarketError('仅支持基线单扫描 JPEG 图片', 400, 'invalid')
    }

    // Strict segment allowlist (SOI at start, EOI at end, RST0-7 inside entropy scan data).
    if (!JPEG_ALLOWED_SEGMENT_MARKERS.has(marker)) {
      throw new MarketError('JPEG 图片包含不受支持的数据段', 400, 'invalid')
    }

    if (offset + 2 > bytes.byteLength) {
      throw new MarketError('图片数据不完整', 400, 'invalid')
    }
    const segLen = bytes.readUInt16BE(offset)
    if (segLen < 2 || offset + segLen > bytes.byteLength) {
      throw new MarketError('图片数据不完整', 400, 'invalid')
    }

    const segDataStart = offset + 2
    const segDataLen = segLen - 2

    if (marker === 0xc0) {
      sofCount += 1
      if (sofCount > 1) {
        throw new MarketError('不支持多帧图片', 400, 'invalid')
      }
      if (segLen < 8) {
        throw new MarketError('JPEG 帧头无效', 400, 'invalid')
      }
      const precision = bytes[segDataStart]
      height = bytes.readUInt16BE(segDataStart + 1)
      width = bytes.readUInt16BE(segDataStart + 3)
      const componentCount = bytes[segDataStart + 5]
      if (precision !== 8 || (componentCount !== 1 && componentCount !== 3)) {
        throw new MarketError('仅支持 8 位灰度或 3 通道基线 JPEG 图片', 400, 'invalid')
      }
      if (segLen !== 8 + 3 * componentCount) {
        throw new MarketError('JPEG 帧头无效', 400, 'invalid')
      }
      const ids = new Set<number>()
      for (let k = 0; k < componentCount; k++) {
        const compId = bytes[segDataStart + 6 + k * 3]
        if (compId < 1 || compId > componentCount || ids.has(compId)) {
          throw new MarketError('JPEG 颜色通道格式不受支持', 400, 'invalid')
        }
        ids.add(compId)
      }
      sofComponentIds = ids
      assertPictureSides(width, height)
    }

    offset += segLen

    if (marker === 0xda) {
      if (sofCount !== 1 || !sofComponentIds) {
        throw new MarketError('JPEG 帧顺序无效', 400, 'invalid')
      }
      sosCount += 1
      if (sosCount > 1) {
        throw new MarketError('仅支持基线单扫描 JPEG 图片', 400, 'invalid')
      }
      if (segDataLen < 4) {
        throw new MarketError('JPEG 扫描头无效', 400, 'invalid')
      }
      const scanComponents = bytes[segDataStart]
      if (scanComponents !== sofComponentIds.size || segLen !== 6 + 2 * scanComponents) {
        throw new MarketError('仅支持基线单扫描 JPEG 图片', 400, 'invalid')
      }
      const scanIds = new Set<number>()
      for (let k = 0; k < scanComponents; k++) {
        const compId = bytes[segDataStart + 1 + k * 2]
        if (!sofComponentIds.has(compId) || scanIds.has(compId)) {
          throw new MarketError('仅支持基线单扫描 JPEG 图片', 400, 'invalid')
        }
        scanIds.add(compId)
      }
      const ss = bytes[segDataStart + 1 + scanComponents * 2]
      const se = bytes[segDataStart + 2 + scanComponents * 2]
      const ahAl = bytes[segDataStart + 3 + scanComponents * 2]
      if (ss !== 0 || se !== 63 || ahAl !== 0) {
        throw new MarketError('仅支持基线单扫描 JPEG 图片', 400, 'invalid')
      }

      // Scan entropy-coded data until the next non-stuffed, non-RST marker.
      while (offset < bytes.byteLength) {
        if (bytes[offset] !== 0xff) {
          offset++
          continue
        }
        let next = offset + 1
        while (next < bytes.byteLength && bytes[next] === 0xff) {
          next++
        }
        if (next >= bytes.byteLength) {
          throw new MarketError('图片数据不完整', 400, 'invalid')
        }
        const code = bytes[next]
        if (code === 0x00 || (code >= 0xd0 && code <= 0xd7)) {
          offset = next + 1
          continue
        }
        offset = next - 1
        break
      }
    }
  }

  if (!seenEoi || sofCount !== 1 || sosCount !== 1) {
    throw new MarketError('图片数据不完整', 400, 'invalid')
  }

  return { width, height }
}

export function validatePictureContainer(
  bytes: Buffer,
  expectedFormat: MarketPictureFormat,
): { width: number; height: number } {
  if (bytes.byteLength === 0) {
    throw new MarketError('图片内容不能为空', 400, 'invalid')
  }
  if (bytes.byteLength > MARKET_PICTURE_MAX_BYTES) {
    throw new MarketError('图片不能超过 1 MB', 413, 'too_large')
  }
  return expectedFormat === 'png'
    ? validatePngContainer(bytes)
    : validateJpegContainer(bytes)
}

export function stripPngToAllowedChunks(bytes: Buffer): Buffer {
  if (bytes.byteLength < 8 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return bytes
  }
  const parts: Buffer[] = [bytes.subarray(0, 8)]
  let offset = 8
  while (offset + 12 <= bytes.byteLength) {
    const length = bytes.readUInt32BE(offset)
    const total = 12 + length
    if (length > 0x7fffffff || offset + total > bytes.byteLength) {
      return bytes
    }
    const chunkType = bytes.toString('ascii', offset + 4, offset + 8)
    if (PNG_ALLOWED_CHUNKS.has(chunkType)) {
      parts.push(bytes.subarray(offset, offset + total))
    }
    offset += total
    if (chunkType === 'IEND') break
  }
  return Buffer.concat(parts)
}

export async function decodeAndBuildPicturePreview(
  bytes: Buffer,
  expectedFormat: MarketPictureFormat,
  signal?: AbortSignal,
): Promise<DecodedMarketPicture> {
  const container = validatePictureContainer(bytes, expectedFormat)

  return await runQueuedPictureDecode(async () => {
    const sharpOptions: sharp.SharpOptions = {
      failOn: 'warning',
      limitInputPixels: MARKET_PICTURE_MAX_INPUT_PIXELS,
      unlimited: false,
    }

    let metadata: sharp.Metadata
    try {
      metadata = await sharp(bytes, sharpOptions).metadata()
    } catch {
      throw new MarketError('图片解码失败或格式无效', 400, 'invalid')
    }

    if (metadata.format !== expectedFormat) {
      throw new MarketError('图片格式与声明不符', 400, 'invalid')
    }
    if (metadata.pages !== undefined && metadata.pages > 1) {
      throw new MarketError('不支持多帧图片', 400, 'invalid')
    }
    if (metadata.exif || metadata.xmp || metadata.iptc) {
      throw new MarketError('图片不能包含 EXIF/XMP/IPTC 元数据', 400, 'invalid')
    }
    if (
      metadata.width !== container.width ||
      metadata.height !== container.height
    ) {
      throw new MarketError('图片尺寸无效', 400, 'invalid')
    }
    assertPictureSides(metadata.width, metadata.height)

    let previewFormat: MarketPictureFormat = 'jpeg'
    let previewBytes: Buffer
    try {
      let isTransparent = false
      if (expectedFormat === 'png' && metadata.hasAlpha) {
        const stats = await sharp(bytes, sharpOptions).stats()
        isTransparent = !stats.isOpaque
      }

      const pipeline = sharp(bytes, sharpOptions).resize({
        width: MARKET_PICTURE_PREVIEW_MAX_SIDE,
        height: MARKET_PICTURE_PREVIEW_MAX_SIDE,
        fit: 'inside',
        withoutEnlargement: true,
      })

      if (isTransparent) {
        previewFormat = 'png'
        const rawPngPreview = await pipeline
          .png({ palette: true, compressionLevel: 9 })
          .toBuffer()
        previewBytes = stripPngToAllowedChunks(rawPngPreview)
      } else {
        previewFormat = 'jpeg'
        const opaquePipeline = metadata.hasAlpha ? pipeline.removeAlpha() : pipeline
        previewBytes = await opaquePipeline
          .jpeg({ quality: MARKET_PICTURE_PREVIEW_QUALITY, progressive: false })
          .toBuffer()
      }
    } catch {
      throw new MarketError('图片解码失败或格式无效', 400, 'invalid')
    }

    if (
      previewBytes.byteLength === 0 ||
      previewBytes.byteLength > MARKET_PICTURE_PREVIEW_MAX_BYTES
    ) {
      throw new MarketError('预览图生成失败', 400, 'invalid')
    }

    const previewSha256 = createHash('sha256').update(previewBytes).digest('hex')
    return {
      format: expectedFormat,
      width: container.width,
      height: container.height,
      previewFormat,
      previewBytes,
      previewSha256,
    }
  }, signal)
}

export function toMarketPictureDto(
  row: {
    sha256: string
    size: number
    width: number
    height: number
    storageKey: string
    previewKey: string
  },
  includeUrls = true,
): MarketPictureDto {
  return {
    id: `custom-${row.sha256}`,
    ...(includeUrls
      ? {
          url: marketFileUrl(row.storageKey),
          previewUrl: marketFileUrl(row.previewKey),
        }
      : {}),
    bytes: row.size,
    width: row.width,
    height: row.height,
  }
}

interface ExistingPictureRow {
  id: string
  sha256: string
  format: string
  size: number
  width: number
  height: number
  storageKey: string
  previewKey: string
}

async function findReusableUnusedPicture(
  tx: Pick<typeof prisma, '$queryRaw'>,
  userId: number,
  sha256: string,
  format: MarketPictureFormat,
): Promise<ExistingPictureRow | null> {
  // Reuse only rows strictly younger than the 59-minute link window (30s safety margin)
  // so a client retrying after 409 picture_missing always gets a fresh publishable row.
  const maxReuseAgeMs = MARKET_PICTURE_LINK_MAX_AGE_MS - 30_000
  const rows = await tx.$queryRaw<ExistingPictureRow[]>`
    SELECT id, sha256, format, size, width, height, "storageKey", "previewKey"
    FROM "market_pictures"
    WHERE "userId" = ${userId}
      AND "itemId" IS NULL
      AND sha256 = ${sha256}
      AND format = ${format}
      AND "createAt" > (clock_timestamp() AT TIME ZONE 'UTC') - (${maxReuseAgeMs} * INTERVAL '1 millisecond')
    ORDER BY "createAt" DESC, id DESC
    LIMIT 1
  `
  return rows[0] ?? null
}

export async function uploadMarketPicture(request: Request): Promise<{
  picture: MarketPictureDto
  created: boolean
}> {
  const session = await requireMarketSession()
  assertObjectStorageAvailable()
  assertNotAborted(request.signal)

  const rate = await consumeRateLimit(`market:picture:user:${session.id}`, {
    limit: MARKET_PICTURE_UPLOAD_RATE_LIMIT,
    windowMs: MARKET_PICTURE_UPLOAD_RATE_WINDOW_MS,
  })
  if (!rate.allowed) {
    const retryAfterSeconds = Math.max(1, Math.ceil(rate.retryAfterMs / 1000))
    throw new MarketError('上传过于频繁，请稍后再试', 429, 'rate_limited', retryAfterSeconds)
  }

  const expectedFormat = parsePictureContentType(request.headers.get('content-type'))
  let bytes: Buffer
  try {
    bytes = await readLimitedBytes(request, MARKET_PICTURE_MAX_BYTES, {
      timeoutMs: MARKET_PICTURE_BODY_TIMEOUT_MS,
      signal: request.signal,
    })
  } catch (error) {
    if (error instanceof RequestBodyAbortedError) {
      throw new MarketError('请求已取消', 499, 'aborted')
    }
    throw error
  }
  assertNotAborted(request.signal)
  validatePictureContainer(bytes, expectedFormat)

  const sha256 = createHash('sha256').update(bytes).digest('hex')

  // Fast-path idempotent retry while the user's previous upload is still unused.
  const existingBeforeDecode = await findReusableUnusedPicture(
    prisma,
    session.id,
    sha256,
    expectedFormat,
  )
  if (existingBeforeDecode) {
    await collectMarketFileGarbage()
    return { picture: toMarketPictureDto(existingBeforeDecode, true), created: false }
  }

  // Pre-check unused picture limit before running sharp or touching object storage.
  let unusedCount = await prisma.marketPicture.count({
    where: { userId: session.id, itemId: null },
  })
  if (unusedCount >= MARKET_PICTURE_MAX_UNUSED_PER_USER) {
    await collectMarketFileGarbage()
    unusedCount = await prisma.marketPicture.count({
      where: { userId: session.id, itemId: null },
    })
    if (unusedCount >= MARKET_PICTURE_MAX_UNUSED_PER_USER) {
      throw new MarketError('上传的图片太多了，请一小时后再试', 409, 'limit_reached')
    }
  }

  const decoded = await decodeAndBuildPicturePreview(bytes, expectedFormat, request.signal)
  assertNotAborted(request.signal)

  const uuid = randomUUID()
  const ext = expectedFormat === 'png' ? 'png' : 'jpg'
  const previewExt = decoded.previewFormat === 'png' ? 'png' : 'jpg'
  const storageKey = `market/pictures/${uuid}.${ext}`
  const previewKey = `market/pictures/${uuid}-480.${previewExt}`

  // Create staging row with userId=null so concurrent requests cannot see or claim
  // a half-uploaded picture, while GC can still sweep it if the process crashes mid-upload.
  const stagingRow = await prisma.marketPicture.create({
    data: {
      id: generateMarketItemId(),
      userId: null,
      itemId: null,
      sha256,
      format: decoded.format,
      size: bytes.byteLength,
      width: decoded.width,
      height: decoded.height,
      storageKey,
      previewKey,
      inPublic: false,
      createAt: new Date(),
    },
    select: {
      id: true,
      sha256: true,
      format: true,
      size: true,
      width: true,
      height: true,
      storageKey: true,
      previewKey: true,
    },
  })

  try {
    await withStorageKeysLock([storageKey, previewKey], async () => {
      await putObject(storageKey, bytes, { sha256 })
      await putObject(previewKey, decoded.previewBytes, { sha256: decoded.previewSha256 })
    })
  } catch (error) {
    console.error('[market] failed to upload picture files:', stagingRow.id, error)
    await deleteUnlinkedMarketAsset('picture', stagingRow.id, [storageKey, previewKey]).catch(
      () => {},
    )
    throw new MarketError('图片上传失败，请稍后重试', 503, 'unavailable')
  }

  let result: { picture: MarketPictureDto; created: boolean }
  try {
    assertNotAborted(request.signal)
    result = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
        await tx.$executeRaw`SET LOCAL statement_timeout = '10s'`
        await tx.$queryRaw`SELECT id FROM "users" WHERE id = ${session.id} FOR UPDATE`

        assertNotAborted(request.signal)

        const existing = await findReusableUnusedPicture(tx, session.id, sha256, expectedFormat)
        if (existing) {
          return { picture: toMarketPictureDto(existing, true), created: false }
        }

        const currentUnused = await tx.marketPicture.count({
          where: { userId: session.id, itemId: null },
        })
        if (currentUnused >= MARKET_PICTURE_MAX_UNUSED_PER_USER) {
          throw new MarketError('上传的图片太多了，请一小时后再试', 409, 'limit_reached')
        }

        await tx.marketPicture.update({
          where: { id: stagingRow.id },
          data: { userId: session.id },
        })
        return { picture: toMarketPictureDto(stagingRow, true), created: true }
      },
      { timeout: 10_000 },
    )
  } catch (error) {
    await deleteUnlinkedMarketAsset('picture', stagingRow.id, [storageKey, previewKey]).catch(
      () => {},
    )
    throw error
  }

  if (!result.created) {
    await deleteUnlinkedMarketAsset('picture', stagingRow.id, [storageKey, previewKey]).catch(
      () => {},
    )
  }

  await collectMarketFileGarbage()
  return result
}
