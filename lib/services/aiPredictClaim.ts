import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import type { PredictionItem } from './aiPredict'

export const CLAIM_TOKEN_TTL_MS = 10_000
const CLAIM_KEY_DOMAIN = 'keytao-ai-predict-claim-v1:'
const IV_BYTES = 12
const TAG_BYTES = 16
const MAX_TOKEN_LENGTH = 16_384

interface SealedClaimPayload {
  v: 1
  u: number
  j: string
  e: number
  w?: number
  gw?: number
  i: PredictionItem[]
}

function claimSecretKey(): Buffer {
  const jwtSecret = process.env.JWT_SECRET?.trim()
  if (process.env.NODE_ENV === 'production' && !jwtSecret) {
    throw new Error('JWT_SECRET is required in production')
  }
  const seed = jwtSecret || 'your-secret-key'
  return createHash('sha256').update(CLAIM_KEY_DOMAIN).update(seed).digest()
}

export function sealPredictionClaim(params: {
  userId: number
  jti: string
  items: PredictionItem[]
  nowMs?: number
  ttlMs?: number
  windowStart?: Date
  globalWindowStart?: Date
}): string {
  const nowMs = params.nowMs ?? Date.now()
  const ttlMs = params.ttlMs ?? CLAIM_TOKEN_TTL_MS
  const hasDistinctGlobalWindow = Boolean(
    params.windowStart
    && params.globalWindowStart
    && params.globalWindowStart.getTime() !== params.windowStart.getTime(),
  )
  const payload: SealedClaimPayload = {
    v: 1,
    u: params.userId,
    j: params.jti,
    e: nowMs + ttlMs,
    ...(params.windowStart ? { w: params.windowStart.getTime() } : {}),
    ...(hasDistinctGlobalWindow ? { gw: params.globalWindowStart!.getTime() } : {}),
    i: params.items,
  }
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', claimSecretKey(), iv)
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, ciphertext]).toString('base64url')
}

export function openPredictionClaim(
  token: string,
  expectedUserId: number,
  nowMs = Date.now(),
): { jti: string; items: PredictionItem[]; windowStart?: Date; globalWindowStart?: Date } | null {
  if (!token || token.length > MAX_TOKEN_LENGTH || !/^[A-Za-z0-9_-]+$/.test(token)) {
    return null
  }
  let buf: Buffer
  try {
    buf = Buffer.from(token, 'base64url')
  } catch {
    return null
  }
  if (buf.length <= IV_BYTES + TAG_BYTES) return null

  const iv = buf.subarray(0, IV_BYTES)
  const tag = buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES)
  const ciphertext = buf.subarray(IV_BYTES + TAG_BYTES)

  let plaintext: string
  try {
    const decipher = createDecipheriv('aes-256-gcm', claimSecretKey(), iv)
    decipher.setAuthTag(tag)
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(plaintext)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Partial<SealedClaimPayload>
  if (
    record.v !== 1
    || record.u !== expectedUserId
    || typeof record.j !== 'string'
    || record.j.length < 8
    || record.j.length > 128
    || typeof record.e !== 'number'
    || !Number.isFinite(record.e)
    || nowMs > record.e
    || !Array.isArray(record.i)
    || record.i.length === 0
    || (record.w !== undefined && (typeof record.w !== 'number' || !Number.isSafeInteger(record.w) || record.w <= 0))
    || (record.gw !== undefined && (typeof record.gw !== 'number' || !Number.isSafeInteger(record.gw) || record.gw <= 0))
  ) {
    return null
  }
  return {
    jti: record.j,
    items: record.i,
    ...(record.w !== undefined ? { windowStart: new Date(record.w) } : {}),
    ...(record.gw !== undefined ? { globalWindowStart: new Date(record.gw) } : {}),
  }
}
