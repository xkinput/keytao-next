import { createHmac } from 'node:crypto'
import { encodeTokenPayload, type FileToken } from '../workers/scheme-files/src/token'

export const PRESIGN_EXPIRY_SECONDS = 10 * 60
export const DEFAULT_PUBLIC_CDN_BASE_URL = 'https://dl.keytao.rea.ink'
const DEFAULT_OBJECT_REQUEST_TIMEOUT_MS = 5_000
const PUBLISH_OBJECT_TIMEOUT_MS = 30_000

export class ObjectStorageError extends Error {
  readonly status?: number

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'ObjectStorageError'
    this.status = status
  }
}

export function isObjectNotFoundError(error: unknown): boolean {
  return error instanceof ObjectStorageError && error.status === 404
}

function storageConfig() {
  const secret = process.env.FILES_SIGNING_SECRET
  const baseUrl = process.env.FILES_BASE_URL?.trim() || 'https://files.keytao.rea.ink'
  if (!secret?.trim()) throw new Error('Object storage is not configured')
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    throw new Error('Object storage is not configured')
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Object storage is not configured')
  }
  return { origin: url.origin, secret }
}

export function isObjectStorageConfigured(): boolean {
  try {
    storageConfig()
    return true
  } catch {
    return false
  }
}

export function marketFileUrl(storageKey: string): string {
  const raw = (process.env.CDN_PUBLIC_BASE_URL?.trim() || DEFAULT_PUBLIC_CDN_BASE_URL).replace(/\/+$/, '')
  const base = raw || DEFAULT_PUBLIC_CDN_BASE_URL
  return `${base}/${storageKey.replace(/^\/+/, '')}`
}

function contentTypeForKey(key: string): string {
  if (key.endsWith('.json')) return 'application/json; charset=utf-8'
  if (key.endsWith('.jpg')) return 'image/jpeg'
  if (key.endsWith('.png')) return 'image/png'
  return 'application/zip'
}

function signedUrl(path: string, payload: FileToken) {
  const { origin, secret } = storageConfig()
  const encoded = encodeTokenPayload(payload)
  const signature = createHmac('sha256', secret).update(encoded).digest('hex')
  return `${origin}/${path}/${encoded}.${signature}`
}

function expiration() {
  return Math.floor(Date.now() / 1000) + PRESIGN_EXPIRY_SECONDS
}

export function presignPut(key: string, { contentLength, sha256 }: { contentLength: number; sha256: string }) {
  if (!Number.isSafeInteger(contentLength) || contentLength < 1 || !/^[a-f0-9]{64}$/i.test(sha256)) {
    throw new Error('Invalid object upload metadata')
  }
  const url = signedUrl('u', { op: 'put', key, size: contentLength, sha256: sha256.toLowerCase(), exp: expiration() })
  return { url, headers: { 'Content-Length': String(contentLength), 'Content-Type': contentTypeForKey(key) } }
}

export function presignGet(key: string, filename: string): string {
  return signedUrl('d', { op: 'get', key, filename, exp: expiration() })
}

export async function putObject(
  key: string,
  body: string | Uint8Array,
  { sha256 }: { sha256: string },
): Promise<void> {
  const payload = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body)
  const { url, headers } = presignPut(key, { contentLength: payload.byteLength, sha256 })
  const response = await fetch(url, {
    method: 'PUT',
    headers,
    body: payload,
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(DEFAULT_OBJECT_REQUEST_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new ObjectStorageError(`Object storage PUT failed (${response.status})`, response.status)
  }
}

async function objectRequest(
  key: string,
  op: 'head' | 'delete' | 'publish' | 'unpublish',
  timeoutMs = DEFAULT_OBJECT_REQUEST_TIMEOUT_MS,
) {
  const url = signedUrl(`internal/${op}`, { op, key, exp: expiration() })
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  })
  const allowNotFound = op === 'head' || op === 'delete'
  if (!response.ok && (!allowNotFound || response.status !== 404)) {
    throw new ObjectStorageError(
      `Object storage ${op.toUpperCase()} failed (${response.status})`,
      response.status,
    )
  }
  return response
}

export async function headObject(key: string): Promise<{ size: number; sha256: string } | null> {
  const response = await objectRequest(key, 'head')
  if (response.status === 404) return null
  const metadata: unknown = await response.json()
  if (!metadata || typeof metadata !== 'object' || !('size' in metadata) || !('sha256' in metadata)
    || typeof metadata.size !== 'number' || !Number.isSafeInteger(metadata.size) || metadata.size < 0
    || typeof metadata.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(metadata.sha256)) {
    throw new Error('Object storage returned invalid metadata')
  }
  return { size: metadata.size, sha256: metadata.sha256 }
}

export async function deleteObject(key: string): Promise<void> {
  await objectRequest(key, 'delete')
}

export async function publishObject(key: string): Promise<void> {
  await objectRequest(key, 'publish', PUBLISH_OBJECT_TIMEOUT_MS)
}

export async function unpublishObject(key: string): Promise<void> {
  await objectRequest(key, 'unpublish', PUBLISH_OBJECT_TIMEOUT_MS)
}
