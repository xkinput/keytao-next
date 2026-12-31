import { createGunzip } from 'node:zlib'

export const INPUT_MEMORY_FORMAT_VERSION = 1
export const MAX_GZIP_BYTES = 4 * 1024 * 1024
export const MAX_TEXT_BYTES = 16 * 1024 * 1024
export const MAX_LINE_BYTES = 1024
export const MAX_MARKS = 5_000
export const MAX_DICT_TICKS = 256
export const DEFAULT_BODY_READ_TIMEOUT_MS = 30_000
export const INPUT_MEMORY_MAX_USER_CONCURRENT_PUTS = 1
export const INPUT_MEMORY_MAX_PROCESS_CONCURRENT_PUTS = 4
export const INPUT_MEMORY_CONCURRENCY_RETRY_AFTER_SEC = 2

const activePutsByUser = new Map<number, number>()
let activeProcessPuts = 0

export function acquireInputMemoryPutSlot(userId: number): boolean {
  const userActive = activePutsByUser.get(userId) ?? 0
  if (
    userActive >= INPUT_MEMORY_MAX_USER_CONCURRENT_PUTS
    || activeProcessPuts >= INPUT_MEMORY_MAX_PROCESS_CONCURRENT_PUTS
  ) {
    return false
  }
  activePutsByUser.set(userId, userActive + 1)
  activeProcessPuts += 1
  return true
}

export function releaseInputMemoryPutSlot(userId: number): void {
  const userActive = activePutsByUser.get(userId) ?? 0
  if (userActive <= 1) {
    activePutsByUser.delete(userId)
  } else {
    activePutsByUser.set(userId, userActive - 1)
  }
  activeProcessPuts = Math.max(0, activeProcessPuts - 1)
}

const WRITE_CHUNK_BYTES = 16 * 1024
const EMPTY_BUFFER = Buffer.alloc(0)
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/
const UINT_PATTERN = /^(?:0|[1-9]\d*)$/
const POSITIVE_INT_PATTERN = /^[1-9]\d*$/
const SIGNED_INT_PATTERN = /^(?:0|-?[1-9]\d*)$/
const NON_NEG_FLOAT_PATTERN = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/

export type InputMemoryFormatReason =
  | 'empty_body'
  | 'gzip_too_large'
  | 'body_timeout'
  | 'invalid_gzip'
  | 'text_too_large'
  | 'line_too_long'
  | 'invalid_utf8'
  | 'empty_line'
  | 'missing_header'
  | 'invalid_header'
  | 'unsupported_version'
  | 'invalid_record'
  | 'unsorted'
  | 'duplicate_line'
  | 'duplicate_key'
  | 'too_many_marks'
  | 'too_many_ticks'

export class InputMemoryFormatError extends Error {
  readonly reason: InputMemoryFormatReason

  constructor(reason: InputMemoryFormatReason, message = '输入记忆文件格式无效') {
    super(message)
    this.name = 'InputMemoryFormatError'
    this.reason = reason
  }
}

export class InputMemoryEntryLimitError extends Error {
  readonly count: number
  readonly maxEntries: number

  constructor(count: number, maxEntries: number) {
    super('输入记忆词条超出额度上限')
    this.name = 'InputMemoryEntryLimitError'
    this.count = count
    this.maxEntries = maxEntries
  }
}

export interface ParsedInputMemory {
  version: number
  count: number
  marks: number
  ticks: number
  textBytes: number
}

export interface ParseInputMemoryOptions {
  maxEntries?: number
}

function isValidTextField(value: string): boolean {
  return value.length > 0 && !CONTROL_CHAR_PATTERN.test(value)
}

function isValidUint(value: string): boolean {
  if (!UINT_PATTERN.test(value)) return false
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed >= 0
}

function isValidPositiveInt(value: string): boolean {
  if (!POSITIVE_INT_PATTERN.test(value)) return false
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed >= 1
}

function parseSignedInt(value: string): number | null {
  if (!SIGNED_INT_PATTERN.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function isValidNonNegFloat(value: string): boolean {
  if (!NON_NEG_FLOAT_PATTERN.test(value)) return false
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0
}

export async function readLimitedBinaryBody(
  request: Request,
  maxBytes = MAX_GZIP_BYTES,
  timeoutMs = DEFAULT_BODY_READ_TIMEOUT_MS,
): Promise<Buffer> {
  const declaredLength = request.headers.get('content-length')
  let declaredBytes: number | null = null
  if (declaredLength !== null) {
    const trimmed = declaredLength.trim()
    const parsed = Number(trimmed)
    if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(parsed)) {
      throw new InputMemoryFormatError('invalid_gzip', '请求体长度无效')
    }
    if (parsed > maxBytes) {
      throw new InputMemoryFormatError('gzip_too_large', '压缩文件超过 4 MB 限制')
    }
    declaredBytes = parsed
  }

  if (!request.body) {
    return EMPTY_BUFFER
  }

  const reader = request.body.getReader()
  let directBuf: Buffer | null = declaredBytes !== null && declaredBytes > 0
    ? Buffer.allocUnsafe(declaredBytes)
    : null
  const chunks: Uint8Array[] = []
  let total = 0
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = Date.now() + Math.max(1, timeoutMs)

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      reject(new InputMemoryFormatError('body_timeout', '上传超时，请重试'))
      void reader.cancel().catch(() => undefined)
    }, Math.max(1, timeoutMs))
  })
  // Prevent unhandled rejection if the read loop throws before the timer fires.
  timeoutPromise.catch(() => undefined)

  try {
    while (true) {
      if (timedOut || Date.now() > deadline) {
        timedOut = true
        void reader.cancel().catch(() => undefined)
        throw new InputMemoryFormatError('body_timeout', '上传超时，请重试')
      }
      const readPromise = reader.read()
      readPromise.catch(() => undefined)
      const { done, value } = await Promise.race([readPromise, timeoutPromise])
      if (timedOut) {
        throw new InputMemoryFormatError('body_timeout', '上传超时，请重试')
      }
      if (done) break
      if (!value || value.byteLength === 0) continue

      const nextTotal = total + value.byteLength
      if (nextTotal > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new InputMemoryFormatError('gzip_too_large', '压缩文件超过 4 MB 限制')
      }
      if (directBuf !== null) {
        if (nextTotal <= directBuf.byteLength) {
          directBuf.set(value, total)
        } else {
          if (total > 0) chunks.push(directBuf.subarray(0, total))
          chunks.push(value)
          directBuf = null
        }
      } else {
        chunks.push(value)
      }
      total = nextTotal
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (timedOut) {
      void reader.cancel().catch(() => undefined)
    }
    try {
      reader.releaseLock()
    } catch {
      // Lock may already be released after cancellation.
    }
  }

  if (directBuf !== null) {
    return total === directBuf.byteLength ? directBuf : directBuf.subarray(0, total)
  }
  if (chunks.length === 0) {
    return EMPTY_BUFFER
  }
  if (chunks.length === 1) {
    const only = chunks[0]
    chunks.length = 0
    return Buffer.from(only.buffer, only.byteOffset, only.byteLength)
  }
  const out = Buffer.concat(chunks, total)
  chunks.length = 0
  return out
}

/**
 * Streams gunzipped bytes and validates the input memory format with O(1) working memory.
 * Rejects gzip bombs and over-limit documents before allocating beyond a single small chunk.
 */
export async function parseInputMemoryGzip(
  gzipBytes: Uint8Array,
  options?: ParseInputMemoryOptions,
): Promise<ParsedInputMemory> {
  if (gzipBytes.byteLength === 0) {
    throw new InputMemoryFormatError('empty_body', '内容不能为空')
  }
  if (gzipBytes.byteLength > MAX_GZIP_BYTES) {
    throw new InputMemoryFormatError('gzip_too_large', '压缩文件超过 4 MB 限制')
  }

  const maxEntries = options?.maxEntries
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let sawHeader = false
  let count = 0
  let marks = 0
  let ticks = 0
  let textBytes = 0
  let pending: Buffer = EMPTY_BUFFER
  let prevLineBytes: Buffer | null = null
  let prevKey: string | null = null

  function processLine(lineBytes: Buffer): void {
    if (lineBytes.byteLength === 0) {
      throw new InputMemoryFormatError('empty_line', '输入记忆文件包含空行')
    }

    let line: string
    try {
      line = decoder.decode(lineBytes)
    } catch {
      throw new InputMemoryFormatError('invalid_utf8', '输入记忆文件编码无效')
    }

    if (!sawHeader) {
      const headerFields = line.split('\t')
      if (headerFields.length !== 2 || headerFields[0] !== 'M' || !isValidPositiveInt(headerFields[1])) {
        throw new InputMemoryFormatError('invalid_header', '输入记忆文件头无效')
      }
      const version = Number(headerFields[1])
      if (version !== INPUT_MEMORY_FORMAT_VERSION) {
        throw new InputMemoryFormatError('unsupported_version', '不支持的输入记忆版本')
      }
      sawHeader = true
      return
    }

    if (prevLineBytes !== null) {
      const cmp = Buffer.compare(prevLineBytes, lineBytes)
      if (cmp === 0) {
        throw new InputMemoryFormatError('duplicate_line', '输入记忆文件存在重复行')
      }
      if (cmp > 0) {
        throw new InputMemoryFormatError('unsorted', '输入记忆文件未按字节排序')
      }
    }

    const fields = line.split('\t')
    for (const field of fields) {
      if (!isValidTextField(field)) {
        throw new InputMemoryFormatError('invalid_record', '输入记忆字段格式无效')
      }
    }

    let key: string
    switch (fields[0]) {
      case 'B': {
        if (fields.length !== 6 || !isValidPositiveInt(fields[4]) || !isValidUint(fields[5])) {
          throw new InputMemoryFormatError('invalid_record', '输入记忆字段格式无效')
        }
        key = `B\t${fields[1]}\t${fields[2]}\t${fields[3]}`
        count += 1
        break
      }
      case 'T': {
        if (fields.length !== 3 || !isValidUint(fields[2])) {
          throw new InputMemoryFormatError('invalid_record', '输入记忆字段格式无效')
        }
        key = `T\t${fields[1]}`
        ticks += 1
        break
      }
      case 'U': {
        if (fields.length !== 5 || !isValidPositiveInt(fields[3]) || !isValidUint(fields[4])) {
          throw new InputMemoryFormatError('invalid_record', '输入记忆字段格式无效')
        }
        key = `U\t${fields[1]}\t${fields[2]}`
        count += 1
        break
      }
      case 'W': {
        if (fields.length !== 7) {
          throw new InputMemoryFormatError('invalid_record', '输入记忆字段格式无效')
        }
        const c = parseSignedInt(fields[4])
        if (c === null || !isValidNonNegFloat(fields[5]) || !isValidUint(fields[6])) {
          throw new InputMemoryFormatError('invalid_record', '输入记忆字段格式无效')
        }
        key = `W\t${fields[1]}\t${fields[2]}\t${fields[3]}`
        if (c > 0) {
          count += 1
        } else {
          marks += 1
        }
        break
      }
      case 'X': {
        if (fields.length !== 4 || !isValidUint(fields[3])) {
          throw new InputMemoryFormatError('invalid_record', '输入记忆字段格式无效')
        }
        key = `X\t${fields[1]}\t${fields[2]}`
        marks += 1
        break
      }
      case 'Y': {
        if (fields.length !== 5 || !isValidUint(fields[4])) {
          throw new InputMemoryFormatError('invalid_record', '输入记忆字段格式无效')
        }
        key = `Y\t${fields[1]}\t${fields[2]}\t${fields[3]}`
        marks += 1
        break
      }
      default:
        throw new InputMemoryFormatError('invalid_record', '输入记忆记录类型无效')
    }

    if (prevKey === key) {
      throw new InputMemoryFormatError('duplicate_key', '输入记忆文件存在重复记录')
    }
    if (ticks > MAX_DICT_TICKS) {
      throw new InputMemoryFormatError('too_many_ticks', '词典时间戳超过 256 条限制')
    }
    if (marks > MAX_MARKS) {
      throw new InputMemoryFormatError('too_many_marks', '删除标记超过 5000 条限制')
    }
    if (maxEntries !== undefined && count > maxEntries) {
      throw new InputMemoryEntryLimitError(count, maxEntries)
    }

    prevKey = key
    prevLineBytes = Buffer.from(lineBytes)
  }

  return new Promise<ParsedInputMemory>((resolve, reject) => {
    let settled = false
    const gunzip = createGunzip({
      chunkSize: WRITE_CHUNK_BYTES,
      maxOutputLength: MAX_TEXT_BYTES + 1,
    })

    const fail = (error: InputMemoryFormatError | InputMemoryEntryLimitError) => {
      if (settled) return
      settled = true
      gunzip.destroy()
      reject(error)
    }

    gunzip.on('data', (chunk: Buffer) => {
      if (settled) return
      try {
        textBytes += chunk.byteLength
        if (textBytes > MAX_TEXT_BYTES) {
          fail(new InputMemoryFormatError('text_too_large', '解压后文本超过 16 MB 限制'))
          return
        }

        let start = 0
        while (start < chunk.byteLength) {
          const nlIndex = chunk.indexOf(0x0a, start)
          if (nlIndex === -1) break
          const sliceLen = nlIndex - start
          if (pending.byteLength + sliceLen > MAX_LINE_BYTES) {
            fail(new InputMemoryFormatError('line_too_long', '单行超过 1 KB 限制'))
            return
          }
          const lineBytes = pending.byteLength > 0
            ? Buffer.concat([pending, chunk.subarray(start, nlIndex)])
            : chunk.subarray(start, nlIndex)
          pending = EMPTY_BUFFER
          processLine(lineBytes)
          start = nlIndex + 1
        }

        if (start < chunk.byteLength) {
          const tail = chunk.subarray(start)
          if (pending.byteLength + tail.byteLength > MAX_LINE_BYTES) {
            fail(new InputMemoryFormatError('line_too_long', '单行超过 1 KB 限制'))
            return
          }
          pending = pending.byteLength > 0
            ? Buffer.concat([pending, tail])
            : Buffer.from(tail)
        }
      } catch (error) {
        if (error instanceof InputMemoryFormatError || error instanceof InputMemoryEntryLimitError) {
          fail(error)
        } else {
          fail(new InputMemoryFormatError('invalid_record'))
        }
      }
    })

    gunzip.on('error', (error: NodeJS.ErrnoException) => {
      if (settled) return
      if (error.code === 'ERR_BUFFER_TOO_LARGE' || error.message.includes('maxOutputLength')) {
        fail(new InputMemoryFormatError('text_too_large', '解压后文本超过 16 MB 限制'))
        return
      }
      fail(new InputMemoryFormatError('invalid_gzip', 'gzip 压缩格式无效'))
    })

    gunzip.on('end', () => {
      if (settled) return
      try {
        if (pending.byteLength > 0) {
          processLine(pending)
          pending = EMPTY_BUFFER
        }
        if (!sawHeader) {
          fail(new InputMemoryFormatError('missing_header', '输入记忆文件缺少版本头'))
          return
        }
        settled = true
        resolve({
          version: INPUT_MEMORY_FORMAT_VERSION,
          count,
          marks,
          ticks,
          textBytes,
        })
      } catch (error) {
        if (error instanceof InputMemoryFormatError || error instanceof InputMemoryEntryLimitError) {
          fail(error)
        } else {
          fail(new InputMemoryFormatError('invalid_record'))
        }
      }
    })

    // Feed compressed input in small slices so backpressure bounds RAM on gzip bombs.
    let offset = 0
    const pump = () => {
      while (!settled && offset < gzipBytes.byteLength) {
        const end = Math.min(offset + WRITE_CHUNK_BYTES, gzipBytes.byteLength)
        const ok = gunzip.write(gzipBytes.subarray(offset, end))
        offset = end
        if (!ok) {
          gunzip.once('drain', pump)
          return
        }
      }
      if (!settled) {
        gunzip.end()
      }
    }

    pump()
  })
}
