import { createHmac } from 'crypto'
import { createChallenge, verifySolution } from 'altcha-lib/v1'
import type { Challenge, Payload } from 'altcha-lib/v1/types'
import { prisma } from '@/lib/prisma'

export interface AltchaVerifyResult {
  ok: boolean
  error?: string
}

const CHALLENGE_TTL_MS = 5 * 60 * 1000
const DEFAULT_MAX_NUMBER = 20_000
const MAX_PAYLOAD_LENGTH = 2048

function resolveMaxNumber(): number {
  const parsed = Number(process.env.ALTCHA_MAX_NUMBER?.trim() ?? '')
  if (Number.isInteger(parsed) && parsed >= 1_000 && parsed <= 500_000) return parsed
  return DEFAULT_MAX_NUMBER
}

function resolveAltchaHmacKey(): string {
  const dedicated = process.env.ALTCHA_HMAC_KEY?.trim()
  if (dedicated) return dedicated

  const jwtSecret = process.env.JWT_SECRET?.trim()
  if (process.env.NODE_ENV === 'production' && !jwtSecret) {
    throw new Error('ALTCHA_HMAC_KEY or JWT_SECRET is required in production')
  }

  return createHmac('sha256', jwtSecret || 'keytao-dev-altcha-key')
    .update('keytao:altcha:v1')
    .digest('hex')
}

export function isAltchaDisabled(): boolean {
  const flag = process.env.ALTCHA_ENABLED?.trim().toLowerCase()
  return flag === '0' || flag === 'false'
}

export async function createAltchaChallenge(maxNumber?: number): Promise<Challenge> {
  const hmacKey = resolveAltchaHmacKey()
  const expires = new Date(Date.now() + CHALLENGE_TTL_MS)
  return createChallenge({
    algorithm: 'SHA-256',
    maxnumber: maxNumber ?? resolveMaxNumber(),
    hmacKey,
    expires,
  })
}

function decodePayload(raw: string): Payload | null {
  try {
    const json = Buffer.from(raw, 'base64').toString('utf8')
    const parsed = JSON.parse(json) as Partial<Payload>
    if (
      !parsed
      || typeof parsed !== 'object'
      || parsed.algorithm !== 'SHA-256'
      || typeof parsed.challenge !== 'string'
      || !/^[0-9a-f]{64}$/i.test(parsed.challenge)
      || typeof parsed.salt !== 'string'
      || typeof parsed.signature !== 'string'
      || !Number.isInteger(parsed.number)
      || parsed.number! < 0
    ) {
      return null
    }
    return parsed as Payload
  } catch {
    return null
  }
}

async function consumeChallengeOnce(challengeHash: string): Promise<'ok' | 'replay' | 'unavailable'> {
  const key = `altcha:used:${challengeHash}`
  try {
    const inserted = await prisma.$queryRaw<{ key: string }[]>`
      INSERT INTO "rate_limit_buckets" ("key", "windowStart", "count")
      VALUES (${key}, now(), 1)
      ON CONFLICT ("key") DO NOTHING
      RETURNING "key"
    `
    return inserted.length > 0 ? 'ok' : 'replay'
  } catch {
    return 'unavailable'
  }
}

/**
 * Verifies a self-hosted ALTCHA Proof-of-Work payload (HMAC signature, expiry, and single-use replay guard).
 */
export async function verifyAltchaPayload(payload: unknown): Promise<AltchaVerifyResult> {
  if (isAltchaDisabled()) return { ok: true }

  const raw = typeof payload === 'string' ? payload.trim() : ''
  if (!raw || raw.length > MAX_PAYLOAD_LENGTH) {
    return { ok: false, error: '请先完成人机安全验证' }
  }

  const decoded = decodePayload(raw)
  if (!decoded) {
    return { ok: false, error: '人机安全验证数据无效，请重试' }
  }

  const saltQuery = decoded.salt.split('?')[1] ?? ''
  const expiresParam = new URLSearchParams(saltQuery).get('expires')
  if (!expiresParam || !/^\d+$/.test(expiresParam)) {
    return { ok: false, error: '人机安全验证已失效，请重新验证' }
  }

  const hmacKey = resolveAltchaHmacKey()
  const valid = await verifySolution(decoded, hmacKey, true)
  if (!valid) {
    return { ok: false, error: '人机安全验证未通过或已过期，请重试' }
  }

  const replayCheck = await consumeChallengeOnce(decoded.challenge)
  if (replayCheck === 'replay') {
    return { ok: false, error: '安全验证已使用，请重新验证' }
  }
  if (replayCheck === 'unavailable') {
    return { ok: false, error: '安全验证服务暂不可用，请稍后重试' }
  }

  return { ok: true }
}
