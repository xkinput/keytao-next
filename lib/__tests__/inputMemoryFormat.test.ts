import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  InputMemoryEntryLimitError,
  InputMemoryFormatError,
  MAX_DICT_TICKS,
  MAX_GZIP_BYTES,
  MAX_LINE_BYTES,
  MAX_MARKS,
  MAX_TEXT_BYTES,
  parseInputMemoryGzip,
  readLimitedBinaryBody,
} from '@/lib/inputMemoryFormat'

function makeGzip(lines: string[], trailingNewline = true): Buffer {
  const text = lines.join('\n') + (trailingNewline ? '\n' : '')
  return gzipSync(Buffer.from(text, 'utf8'))
}

describe('inputMemoryFormat', () => {
  it('parses a valid document and counts entries and marks separately', async () => {
    const bodyLines = [
      'B\t你\t好\t吗\t2\t1700000002',
      'T\tkeytao\t1234',
      'U\t你好\t世界\t5\t1700000001',
      'W\tkeytao\tni hc\t你好\t3\t0.85\t1200',
      'W\tkeytao\tni hc\t旧词\t0\t0.1\t1100',
      'W\tkeytao\tni hc\t删词\t-2\t1e-05\t1000',
      'X\t旧\t词\t1700000003',
      'Y\t旧\t词\t组\t1700000004',
    ].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))

    const result = await parseInputMemoryGzip(makeGzip(['M\t1', ...bodyLines]))
    expect(result.version).toBe(1)
    expect(result.count).toBe(3) // 1 B + 1 U + 1 live W (c > 0)
    expect(result.marks).toBe(4) // 2 deleted W (c <= 0) + 1 X + 1 Y
  })

  it('accepts an empty M\\t1 document with or without trailing newline', async () => {
    expect((await parseInputMemoryGzip(makeGzip(['M\t1'], true))).count).toBe(0)
    expect((await parseInputMemoryGzip(makeGzip(['M\t1'], false))).count).toBe(0)
  })

  it('rejects missing header, wrong version, and duplicate M header', async () => {
    await expect(parseInputMemoryGzip(makeGzip(['U\ta\tb\t1\t1']))).rejects.toMatchObject({ reason: 'invalid_header' })
    await expect(parseInputMemoryGzip(makeGzip(['M\t2']))).rejects.toMatchObject({ reason: 'unsupported_version' })
    await expect(parseInputMemoryGzip(makeGzip(['M\t1', 'M\t1']))).rejects.toMatchObject({ reason: 'invalid_record' })
  })

  it('rejects unsorted lines, duplicate lines, and duplicate keys with different values', async () => {
    await expect(
      parseInputMemoryGzip(makeGzip(['M\t1', 'U\tb\tc\t1\t1', 'U\ta\tc\t1\t1'])),
    ).rejects.toMatchObject({ reason: 'unsorted' })

    await expect(
      parseInputMemoryGzip(makeGzip(['M\t1', 'U\ta\tb\t1\t1', 'U\ta\tb\t1\t1'])),
    ).rejects.toMatchObject({ reason: 'duplicate_line' })

    await expect(
      parseInputMemoryGzip(makeGzip(['M\t1', 'U\ta\tb\t1\t1', 'U\ta\tb\t2\t2'])),
    ).rejects.toMatchObject({ reason: 'duplicate_key' })

    await expect(
      parseInputMemoryGzip(makeGzip(['M\t1', 'W\td\tc\tt\t1\t0.5\t1', 'W\td\tc\tt\t2\t0.5\t2'])),
    ).rejects.toMatchObject({ reason: 'duplicate_key' })
  })

  it('rejects tabs, newlines, carriage returns, NUL, and empty fields inside records', async () => {
    // Embedded tab adds extra field
    await expect(
      parseInputMemoryGzip(makeGzip(['M\t1', 'U\ta\tb\textra\t1\t100'])),
    ).rejects.toThrow(InputMemoryFormatError)
    // Embedded \r (CRLF or CR inside field)
    await expect(
      parseInputMemoryGzip(gzipSync(Buffer.from('M\t1\nU\ta\rb\t1\t100\n', 'utf8'))),
    ).rejects.toMatchObject({ reason: 'invalid_record' })
    await expect(
      parseInputMemoryGzip(gzipSync(Buffer.from('M\t1\r\nU\ta\tb\t1\t100\r\n', 'utf8'))),
    ).rejects.toThrow(InputMemoryFormatError)
    // Embedded \n splits line
    await expect(
      parseInputMemoryGzip(gzipSync(Buffer.from('M\t1\nU\ta\nb\t1\t100\n', 'utf8'))),
    ).rejects.toMatchObject({ reason: 'invalid_record' })
    // Embedded NUL
    await expect(
      parseInputMemoryGzip(gzipSync(Buffer.from('M\t1\nU\ta\x00b\t1\t100\n', 'utf8'))),
    ).rejects.toMatchObject({ reason: 'invalid_record' })
    // Empty line
    await expect(
      parseInputMemoryGzip(gzipSync(Buffer.from('M\t1\n\nU\ta\tb\t1\t100\n', 'utf8'))),
    ).rejects.toMatchObject({ reason: 'empty_line' })
    // Invalid UTF-8
    await expect(
      parseInputMemoryGzip(gzipSync(Buffer.concat([Buffer.from('M\t1\nU\t'), Buffer.from([0xff, 0xfe]), Buffer.from('\tb\t1\t1\n')]))),
    ).rejects.toMatchObject({ reason: 'invalid_utf8' })
  })

  it('rejects lines longer than 1 KB', async () => {
    const exactOk = `U\t${'a'.repeat(MAX_LINE_BYTES - 8)}\tb\t1\t1`
    expect(Buffer.byteLength(exactOk, 'utf8')).toBe(MAX_LINE_BYTES)
    expect((await parseInputMemoryGzip(makeGzip(['M\t1', exactOk]))).count).toBe(1)

    const tooLong = `U\t${'a'.repeat(MAX_LINE_BYTES - 7)}\tb\t1\t1`
    expect(Buffer.byteLength(tooLong, 'utf8')).toBe(MAX_LINE_BYTES + 1)
    await expect(parseInputMemoryGzip(makeGzip(['M\t1', tooLong]))).rejects.toMatchObject({
      reason: 'line_too_long',
    })
  })

  it('rejects more than 5,000 marks', async () => {
    const lines = ['M\t1']
    for (let i = 0; i <= MAX_MARKS; i++) {
      lines.push(`X\ta\t${String(i).padStart(5, '0')}\t1700000000`)
    }
    await expect(parseInputMemoryGzip(makeGzip(lines))).rejects.toMatchObject({
      reason: 'too_many_marks',
    })
  })

  it('refuses gzip bombs before decompressing past the 16 MB text limit', async () => {
    // Bomb 1: 32 MB of zeros compresses to ~32 KB (exceeds 1 KB line immediately on first chunk)
    const zeroBomb = gzipSync(Buffer.alloc(32 * 1024 * 1024))
    expect(zeroBomb.byteLength).toBeLessThan(100 * 1024)
    await expect(parseInputMemoryGzip(zeroBomb)).rejects.toMatchObject({
      reason: 'line_too_long',
    })

    // Bomb 2: 20 MB of valid sorted short lines compresses well under 4 MB, exceeds 16 MB text limit
    const lines: string[] = ['M\t1']
    const linePrefix = 'U\t'
    const pad = 'x'.repeat(200)
    // Each line ~225 bytes -> 80,000 lines ~ 18 MB > 16 MB
    for (let i = 0; i < 80_000; i++) {
      lines.push(`${linePrefix}${String(i).padStart(6, '0')}\t${pad}\t1\t1700000000`)
    }
    const raw = Buffer.from(lines.join('\n') + '\n', 'utf8')
    expect(raw.byteLength).toBeGreaterThan(MAX_TEXT_BYTES)
    const textBomb = gzipSync(raw)
    expect(textBomb.byteLength).toBeLessThan(MAX_GZIP_BYTES)

    await expect(parseInputMemoryGzip(textBomb)).rejects.toMatchObject({
      reason: 'text_too_large',
    })
  })

  it('rejects non-gzip data, empty body, and >4 MB gzip body', async () => {
    await expect(parseInputMemoryGzip(Buffer.alloc(0))).rejects.toMatchObject({ reason: 'empty_body' })
    await expect(parseInputMemoryGzip(Buffer.from('M\t1\n'))).rejects.toMatchObject({ reason: 'invalid_gzip' })
    await expect(parseInputMemoryGzip(Buffer.alloc(MAX_GZIP_BYTES + 1))).rejects.toMatchObject({
      reason: 'gzip_too_large',
    })
  })

  it('rejects more than 256 T lines', async () => {
    const okLines = ['M\t1']
    for (let i = 0; i < MAX_DICT_TICKS; i++) {
      okLines.push(`T\td${String(i).padStart(4, '0')}\t${i}`)
    }
    const ok = await parseInputMemoryGzip(makeGzip(okLines))
    expect(ok.ticks).toBe(MAX_DICT_TICKS)
    expect(ok.count).toBe(0)

    const tooManyLines = [...okLines, `T\td${String(MAX_DICT_TICKS).padStart(4, '0')}\t0`]
    await expect(parseInputMemoryGzip(makeGzip(tooManyLines))).rejects.toMatchObject({
      reason: 'too_many_ticks',
    })
  })

  it('stops parsing immediately when count exceeds maxEntries', async () => {
    const lines = ['M\t1']
    for (let i = 0; i < 50_000; i++) {
      lines.push(`U\t${String(i).padStart(6, '0')}\tb\t1\t1700000000`)
    }
    const gz = makeGzip(lines)
    await expect(parseInputMemoryGzip(gz, { maxEntries: 2_000 })).rejects.toThrow(
      InputMemoryEntryLimitError,
    )
    await expect(parseInputMemoryGzip(gz, { maxEntries: 2_000 })).rejects.toMatchObject({
      count: 2_001,
      maxEntries: 2_000,
    })
  })

  it('aborts slow request bodies once the read deadline expires', async () => {
    const controllers: ReadableStreamDefaultController<Uint8Array>[] = []
    const slowStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controllers.push(controller)
        controller.enqueue(new Uint8Array(1024))
      },
    })
    const req = new Request('http://localhost/api/user/input-memory/content', {
      method: 'PUT',
      body: slowStream,
      // @ts-expect-error node fetch duplex
      duplex: 'half',
    })

    const started = performance.now()
    await expect(readLimitedBinaryBody(req, MAX_GZIP_BYTES, 120)).rejects.toMatchObject({
      reason: 'body_timeout',
    })
    expect(performance.now() - started).toBeLessThan(1_000)
    for (const controller of controllers) {
      try {
        controller.close()
      } catch {
        // Already canceled by timeout handler.
      }
    }
  })
})
