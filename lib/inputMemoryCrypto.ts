import { createCipheriv, createDecipheriv, randomFillSync } from 'node:crypto'

const KEY_BYTES = 32
const NONCE_BYTES = 12
const TAG_BYTES = 16
const HEADER_BYTES = NONCE_BYTES + TAG_BYTES
const CRYPTO_CHUNK_BYTES = 64 * 1024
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
): Buffer<ArrayBuffer> {
  const key = explicitKey ?? getInputMemoryKey()
  if (!key || key.byteLength !== KEY_BYTES) {
    throw new InputMemoryKeyMissingError()
  }
  const out = Buffer.from(new ArrayBuffer(HEADER_BYTES + plaintext.byteLength))
  randomFillSync(out, 0, NONCE_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, out.subarray(0, NONCE_BYTES), { authTagLength: TAG_BYTES })
  cipher.setAAD(aadForUser(userId))

  let writeOffset = HEADER_BYTES
  for (let offset = 0; offset < plaintext.byteLength; offset += CRYPTO_CHUNK_BYTES) {
    const end = Math.min(offset + CRYPTO_CHUNK_BYTES, plaintext.byteLength)
    const part = cipher.update(plaintext.subarray(offset, end))
    if (part.byteLength > 0) {
      part.copy(out, writeOffset)
      writeOffset += part.byteLength
    }
  }
  const tail = cipher.final()
  if (tail.byteLength > 0) {
    tail.copy(out, writeOffset)
  }
  cipher.getAuthTag().copy(out, NONCE_BYTES)
  return out
}

export function decryptInputMemory(
  encrypted: Uint8Array,
  userId: number,
  explicitKey?: Buffer,
): Buffer<ArrayBuffer> {
  const key = explicitKey ?? getInputMemoryKey()
  if (!key || key.byteLength !== KEY_BYTES) {
    throw new InputMemoryKeyMissingError()
  }
  if (encrypted.byteLength <= HEADER_BYTES) {
    throw new InputMemoryDecryptError()
  }
  try {
    const ciphertextLen = encrypted.byteLength - HEADER_BYTES
    const out = Buffer.from(new ArrayBuffer(ciphertextLen))
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      encrypted.subarray(0, NONCE_BYTES),
      { authTagLength: TAG_BYTES },
    )
    decipher.setAAD(aadForUser(userId))
    decipher.setAuthTag(encrypted.subarray(NONCE_BYTES, HEADER_BYTES))

    let writeOffset = 0
    for (let offset = HEADER_BYTES; offset < encrypted.byteLength; offset += CRYPTO_CHUNK_BYTES) {
      const end = Math.min(offset + CRYPTO_CHUNK_BYTES, encrypted.byteLength)
      const part = decipher.update(encrypted.subarray(offset, end))
      if (part.byteLength > 0) {
        part.copy(out, writeOffset)
        writeOffset += part.byteLength
      }
    }
    const tail = decipher.final()
    if (tail.byteLength > 0) {
      tail.copy(out, writeOffset)
    }
    return out
  } catch {
    throw new InputMemoryDecryptError()
  }
}

/**
 * Verifies that stored ciphertext can be authenticated under the current key and user AAD
 * without retaining a full plaintext copy in memory.
 */
export function verifyInputMemoryDecryptable(
  encrypted: Uint8Array,
  userId: number,
  explicitKey?: Buffer,
): void {
  const key = explicitKey ?? getInputMemoryKey()
  if (!key || key.byteLength !== KEY_BYTES) {
    throw new InputMemoryKeyMissingError()
  }
  if (encrypted.byteLength <= HEADER_BYTES) {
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
    decipher.setAuthTag(encrypted.subarray(NONCE_BYTES, HEADER_BYTES))
    for (let offset = HEADER_BYTES; offset < encrypted.byteLength; offset += CRYPTO_CHUNK_BYTES) {
      const end = Math.min(offset + CRYPTO_CHUNK_BYTES, encrypted.byteLength)
      decipher.update(encrypted.subarray(offset, end))
    }
    decipher.final()
  } catch {
    throw new InputMemoryDecryptError()
  }
}
