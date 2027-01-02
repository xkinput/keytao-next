import type { MarketItemKind } from '@prisma/client'
import { DEFAULT_PUBLIC_CDN_BASE_URL } from '@/lib/objectStorage'

export const MARKET_PREVIEWS_TTL_MS = 60_000
export const MARKET_PREVIEWS_FETCH_TIMEOUT_MS = 5_000
export const MARKET_PREVIEWS_INDEX_MAX_BYTES = 2 * 1024 * 1024
export const MARKET_PREVIEW_MAX_DIM = 8192

export const MARKET_PREVIEW_ITEM_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/
export const MARKET_PREVIEW_HASH_PATTERN = /^[0-9a-f]{64}$/
export const MARKET_PREVIEW_DIR_PATTERN = /^[0-9a-f]{16}-r[1-9]\d{0,2}$/

export type ThemePreviewFileName =
  | 'card'
  | 'pc-light'
  | 'pc-dark'
  | 'phone-light'
  | 'phone-dark'

export type KeyboardLayerName = 'letters' | 'numbers' | 'symbols'

export type KeyboardPreviewFileName =
  | 'card'
  | `${KeyboardLayerName}-light`
  | `${KeyboardLayerName}-dark`

export type MarketPreviewFileName = ThemePreviewFileName | KeyboardPreviewFileName

const THEME_PREVIEW_FILES = new Set<string>([
  'card',
  'pc-light',
  'pc-dark',
  'phone-light',
  'phone-dark',
])

const KEYBOARD_PREVIEW_FILES = new Set<string>([
  'card',
  'letters-light',
  'letters-dark',
  'numbers-light',
  'numbers-dark',
  'symbols-light',
  'symbols-dark',
])

const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype'])

export interface MarketPreviewIndexEntry {
  kind: 'theme' | 'keyboard'
  hash: string
  dir: string
  files: Partial<Record<MarketPreviewFileName, readonly [number, number]>>
}

export interface MarketPreviewIndex {
  version: 1
  items: Record<string, MarketPreviewIndexEntry>
}

export interface ResolvedPreviewImage {
  url: string
  width: number
  height: number
}

export interface ResolvedMarketPreview {
  files: Partial<Record<MarketPreviewFileName, ResolvedPreviewImage>>
}

const EMPTY_INDEX: MarketPreviewIndex = Object.freeze({
  version: 1,
  items: Object.freeze({}),
})

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isValidDimension(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= MARKET_PREVIEW_MAX_DIM
  )
}

export function resolvePreviewCdnBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.CDN_PUBLIC_BASE_URL?.trim() || DEFAULT_PUBLIC_CDN_BASE_URL).replace(/\/+$/, '')
  return raw || DEFAULT_PUBLIC_CDN_BASE_URL
}

/**
 * Validates raw JSON parsed from `market/previews/index.json` against the contract.
 * Invalid entries or files are silently dropped; an invalid root returns an empty index.
 */
export function parseMarketPreviewIndex(raw: unknown): MarketPreviewIndex {
  if (!isPlainObject(raw) || raw.version !== 1 || !isPlainObject(raw.items)) {
    return EMPTY_INDEX
  }

  const items: Record<string, MarketPreviewIndexEntry> = Object.create(null)

  for (const [itemId, entryRaw] of Object.entries(raw.items)) {
    if (FORBIDDEN_KEYS.has(itemId) || !MARKET_PREVIEW_ITEM_ID_PATTERN.test(itemId)) {
      continue
    }
    if (!isPlainObject(entryRaw)) {
      continue
    }

    const { kind, hash, dir, files: filesRaw } = entryRaw
    if (kind !== 'theme' && kind !== 'keyboard') {
      continue
    }
    if (typeof hash !== 'string' || !MARKET_PREVIEW_HASH_PATTERN.test(hash)) {
      continue
    }
    if (typeof dir !== 'string' || !MARKET_PREVIEW_DIR_PATTERN.test(dir)) {
      continue
    }
    if (!dir.startsWith(`${hash.slice(0, 16)}-r`)) {
      continue
    }
    if (!isPlainObject(filesRaw)) {
      continue
    }

    const allowedFiles = kind === 'theme' ? THEME_PREVIEW_FILES : KEYBOARD_PREVIEW_FILES
    const files: Partial<Record<MarketPreviewFileName, readonly [number, number]>> = {}
    let validFileCount = 0

    for (const [name, dims] of Object.entries(filesRaw)) {
      if (FORBIDDEN_KEYS.has(name) || !allowedFiles.has(name)) {
        continue
      }
      if (!Array.isArray(dims) || dims.length !== 2) {
        continue
      }
      const [width, height] = dims
      if (!isValidDimension(width) || !isValidDimension(height)) {
        continue
      }
      files[name as MarketPreviewFileName] = [width, height] as const
      validFileCount += 1
    }

    if (validFileCount === 0) {
      continue
    }

    items[itemId] = {
      kind,
      hash,
      dir,
      files,
    }
  }

  return { version: 1, items }
}

export function resolveMarketItemPreview(
  item: { id: string; kind: MarketItemKind; contentHash: string },
  index: MarketPreviewIndex,
  cdnBaseUrl: string = resolvePreviewCdnBaseUrl(),
): ResolvedMarketPreview | null {
  if (item.kind !== 'theme' && item.kind !== 'keyboard') {
    return null
  }
  if (!Object.prototype.hasOwnProperty.call(index.items, item.id)) {
    return null
  }
  const entry = index.items[item.id]
  if (!entry || entry.kind !== item.kind || entry.hash !== item.contentHash) {
    return null
  }

  const base = cdnBaseUrl.replace(/\/+$/, '') || DEFAULT_PUBLIC_CDN_BASE_URL
  const files: Partial<Record<MarketPreviewFileName, ResolvedPreviewImage>> = {}
  let count = 0
  for (const [name, dims] of Object.entries(entry.files)) {
    if (!dims) continue
    files[name as MarketPreviewFileName] = {
      url: `${base}/market/previews/${item.id}/${entry.dir}/${name}.webp`,
      width: dims[0],
      height: dims[1],
    }
    count += 1
  }

  return count > 0 ? { files } : null
}

async function readResponseTextLimited(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<string> {
  const contentLengthHeader = response.headers.get('content-length')
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => {})
      throw new Error('Preview index exceeds size limit')
    }
  }

  if (!response.body) {
    const buffer = await response.arrayBuffer()
    if (buffer.byteLength > maxBytes) {
      throw new Error('Preview index exceeds size limit')
    }
    return new TextDecoder('utf-8').decode(buffer)
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  const onAbort = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', onAbort, { once: true })

  try {
    while (true) {
      if (signal.aborted) {
        throw new Error('Preview index request aborted')
      }
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new Error('Preview index exceeds size limit')
      }
      chunks.push(value)
    }
  } finally {
    signal.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }

  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder('utf-8').decode(merged)
}

interface PreviewCacheState {
  baseUrl: string | null
  lastFetchedAt: number | null
  data: MarketPreviewIndex
  inFlight: Promise<MarketPreviewIndex> | null
}

const cacheState: PreviewCacheState = {
  baseUrl: null,
  lastFetchedAt: null,
  data: EMPTY_INDEX,
  inFlight: null,
}

export function resetMarketPreviewsCache(): void {
  cacheState.baseUrl = null
  cacheState.lastFetchedAt = null
  cacheState.data = EMPTY_INDEX
  cacheState.inFlight = null
}

export interface GetMarketPreviewIndexOptions {
  baseUrl?: string
  fetchImpl?: typeof fetch
  now?: () => number
  timeoutMs?: number
  ttlMs?: number
  maxBytes?: number
}

export async function getMarketPreviewIndex(
  options: GetMarketPreviewIndexOptions = {},
): Promise<MarketPreviewIndex> {
  const baseUrl = (options.baseUrl ?? resolvePreviewCdnBaseUrl()).replace(/\/+$/, '')
  const fetchImpl = options.fetchImpl ?? fetch
  const now = options.now ?? Date.now
  const timeoutMs = options.timeoutMs ?? MARKET_PREVIEWS_FETCH_TIMEOUT_MS
  const ttlMs = options.ttlMs ?? MARKET_PREVIEWS_TTL_MS
  const maxBytes = options.maxBytes ?? MARKET_PREVIEWS_INDEX_MAX_BYTES

  if (cacheState.baseUrl !== baseUrl) {
    cacheState.baseUrl = baseUrl
    cacheState.lastFetchedAt = null
    cacheState.data = EMPTY_INDEX
    cacheState.inFlight = null
  }

  if (cacheState.inFlight) {
    return cacheState.inFlight
  }

  const currentTime = now()
  if (cacheState.lastFetchedAt !== null && currentTime - cacheState.lastFetchedAt < ttlMs) {
    return cacheState.data
  }

  cacheState.lastFetchedAt = currentTime

  const requestPromise = (async (): Promise<MarketPreviewIndex> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetchImpl(`${baseUrl}/market/previews/index.json`, {
        method: 'GET',
        redirect: 'error',
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
        },
      })
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        return cacheState.data
      }
      const text = await readResponseTextLimited(response, maxBytes, controller.signal)
      const parsedJson: unknown = JSON.parse(text)
      if (!isPlainObject(parsedJson) || parsedJson.version !== 1 || !isPlainObject(parsedJson.items)) {
        return cacheState.data
      }
      const validated = parseMarketPreviewIndex(parsedJson)
      cacheState.data = validated
      return validated
    } catch {
      return cacheState.data
    } finally {
      clearTimeout(timer)
      cacheState.inFlight = null
    }
  })()

  cacheState.inFlight = requestPromise
  return requestPromise
}
