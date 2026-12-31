import { randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import {
  decryptInputMemory,
  encryptInputMemory,
  InputMemoryDecryptError,
  InputMemoryKeyMissingError,
  parseInputMemoryKey,
  verifyInputMemoryDecryptable,
} from '@/lib/inputMemoryCrypto'

const ORIGINAL_KEY = process.env.INPUT_MEMORY_KEY

afterEach(() => {
  if (ORIGINAL_KEY === undefined) {
    delete process.env.INPUT_MEMORY_KEY
  } else {
    process.env.INPUT_MEMORY_KEY = ORIGINAL_KEY
  }
})

describe('inputMemoryCrypto', () => {
  it('validates 32-byte base64 keys strictly', () => {
    const valid = randomBytes(32).toString('base64')
    expect(parseInputMemoryKey(valid)?.byteLength).toBe(32)
    expect(parseInputMemoryKey(undefined)).toBeNull()
    expect(parseInputMemoryKey('')).toBeNull()
    expect(parseInputMemoryKey(randomBytes(31).toString('base64'))).toBeNull()
    expect(parseInputMemoryKey(randomBytes(33).toString('base64'))).toBeNull()
    expect(parseInputMemoryKey('not-valid-base64!@#$')).toBeNull()
  })

  it('encrypts and decrypts with user-bound AAD across multi-chunk payloads', () => {
    const key = randomBytes(32)
    const plaintext = Buffer.concat([
      Buffer.from('M\t1\nU\t你好\t世界\t3\t1700000000\n', 'utf8'),
      randomBytes(200 * 1024),
    ])

    const encrypted = encryptInputMemory(plaintext, 42, key)
    expect(encrypted.includes(plaintext)).toBe(false)
    expect(decryptInputMemory(encrypted, 42, key)).toEqual(plaintext)
    expect(() => verifyInputMemoryDecryptable(encrypted, 42, key)).not.toThrow()
  })

  it('fails decryption and verification with wrong userId (AAD mismatch) or wrong key or tampered bytes', () => {
    const key1 = randomBytes(32)
    const key2 = randomBytes(32)
    const plaintext = Buffer.from('M\t1\n', 'utf8')
    const encrypted = encryptInputMemory(plaintext, 42, key1)

    expect(() => decryptInputMemory(encrypted, 43, key1)).toThrow(InputMemoryDecryptError)
    expect(() => decryptInputMemory(encrypted, 42, key2)).toThrow(InputMemoryDecryptError)
    expect(() => verifyInputMemoryDecryptable(encrypted, 43, key1)).toThrow(InputMemoryDecryptError)
    expect(() => verifyInputMemoryDecryptable(encrypted, 42, key2)).toThrow(InputMemoryDecryptError)

    const tampered = Buffer.from(encrypted)
    tampered[tampered.length - 1] ^= 0x01
    expect(() => decryptInputMemory(tampered, 42, key1)).toThrow(InputMemoryDecryptError)
    expect(() => verifyInputMemoryDecryptable(tampered, 42, key1)).toThrow(InputMemoryDecryptError)
    expect(() => decryptInputMemory(Buffer.alloc(28), 42, key1)).toThrow(InputMemoryDecryptError)
  })

  it('throws InputMemoryKeyMissingError when INPUT_MEMORY_KEY is missing', () => {
    delete process.env.INPUT_MEMORY_KEY
    expect(() => encryptInputMemory(Buffer.from('M\t1\n'), 1)).toThrow(InputMemoryKeyMissingError)
    expect(() => decryptInputMemory(Buffer.alloc(64), 1)).toThrow(InputMemoryKeyMissingError)
  })
})
