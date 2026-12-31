import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const KEY_BYTES = 32
const NONCE_BYTES = 12
const TAG_BYTES = 16
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

export class InputMemoryKeyMissingError extends Error {
  constructor() {
    super('INPUT_MEMORY_KEY is missing or invalid')
    this.name = 'InputMemoryKeyMissingError'
  }
}

export class InputMemoryDecryptError extends Error {
  constructor() {
    super('Failed to decrypt input memory')
    this.name = 'InputMemoryDecryptError'
  }
}

function aadForUser(userId: number): Buffer {
  return Buffer.from(`input-memory:${userId}`, 'utf8')
}

export function parseInputMemoryKey(raw: string | undefined): Buffer | null {
  const trimmed = raw?.trim()
  if (!trimmed || !BASE64_PATTERN.test(trimmed)) return null
  const decoded = Buffer.from(trimmed, 'base64')
  if (decoded.byteLength !== KEY_BYTES) return null
  if (decoded.toString('base64').replace(/=+$/, '') !== trimmed.replace(/=+$/, '')) {
    return null
  }
  return decoded
}

export function getInputMemoryKey(): Buffer | null {
  return parseInputMemoryKey(process.env.INPUT_MEMORY_KEY)
}

export function encryptInputMemory(
  plaintext: Uint8Array,
  userId: number,
  explicitKey?: Buffer,
): Buffer {
  const key = explicitKey ?? getInputMemoryKey()
  if (!key || key.byteLength !== KEY_BYTES) {
    throw new InputMemoryKeyMissingError()
  }
  const nonce = randomBytes(NONCE_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES })
  cipher.setAAD(aadForUser(userId))
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext])
}

export function decryptInputMemory(
  encrypted: Uint8Array,
  userId: number,
  explicitKey?: Buffer,
): Buffer {
  const key = explicitKey ?? getInputMemoryKey()
  if (!key || key.byteLength !== KEY_BYTES) {
    throw new InputMemoryKeyMissingError()
  }
  const headerBytes = NONCE_BYTES + TAG_BYTES
  if (encrypted.byteLength <= headerBytes) {
    throw new InputMemoryDecryptError()
  }
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      encrypted.subarray(0, NONCE_BYTES),
      { authTagLength: TAG_BYTES },
    )
    decipher.setAAD(aadForUser(userId))
    decipher.setAuthTag(encrypted.subarray(NONCE_BYTES, headerBytes))
    return Buffer.concat([decipher.update(encrypted.subarray(headerBytes)), decipher.final()])
  } catch {
    throw new InputMemoryDecryptError()
  }
}
