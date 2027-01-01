import { deflateSync } from 'node:zlib'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { readLimitedBytes, RequestBodyAbortedError } from '@/lib/limitedJsonBody'
import { MarketError } from '@/lib/services/market'
import {
  decodeAndBuildPicturePreview,
  MARKET_PICTURE_DECODE_QUEUE_MAX,
  MARKET_PICTURE_MAX_BYTES,
  MARKET_PICTURE_MAX_SIDE,
  MARKET_PICTURE_MIN_SIDE,
  MARKET_PICTURE_PREVIEW_MAX_SIDE,
  parsePictureContentType,
  runQueuedPictureDecode,
  stripPngToAllowedChunks,
  validatePictureContainer,
} from '@/lib/services/marketPictures'

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.length, 0)
  const crcInput = Buffer.concat([typeBuf, data])
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(crcInput), 0)
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
}

function insertPngChunkBeforeIend(png: Buffer, chunk: Buffer): Buffer {
  const iendLen = 12
  return Buffer.concat([png.subarray(0, png.length - iendLen), chunk, png.subarray(png.length - iendLen)])
}

async function makeCleanPng(width: number, height: number, alpha = false): Promise<Buffer> {
  const raw = await sharp({
    create: {
      width,
      height,
      channels: alpha ? 4 : 3,
      background: alpha ? { r: 60, g: 120, b: 200, alpha: 0.5 } : { r: 60, g: 120, b: 200 },
    },
  })
    .png()
    .toBuffer()
  return stripPngToAllowedChunks(raw)
}

function insertJpegSegmentAfterSoi(jpg: Buffer, marker: number, payload: Buffer): Buffer {
  const lenBuf = Buffer.alloc(2)
  lenBuf.writeUInt16BE(payload.length + 2, 0)
  return Buffer.concat([jpg.subarray(0, 2), Buffer.from([0xff, marker]), lenBuf, payload, jpg.subarray(2)])
}

async function makeCleanJpeg(width: number, height: number): Promise<Buffer> {
  return await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 180, g: 90, b: 40 },
    },
  })
    .jpeg({ quality: 85 })
    .toBuffer()
}

/** Builds a tiny valid-looking PNG whose IHDR claims huge dimensions (decompression bomb). */
function makeDecompressionBombPng(width: number, height: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 0 // grayscale
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  const idat = deflateSync(Buffer.alloc(64))
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))])
}

async function expectMarketError(fn: () => unknown | Promise<unknown>, status: number, code: string) {
  try {
    await fn()
    expect.unreachable(`Expected MarketError(${status}, ${code})`)
  } catch (error) {
    expect(error).toBeInstanceOf(MarketError)
    expect((error as MarketError).status).toBe(status)
    expect((error as MarketError).code).toBe(code)
  }
}

describe('marketPictures pure validation & sharp pipeline', () => {
  it('accepts image/jpeg and image/png content types and rejects others', async () => {
    expect(parsePictureContentType('image/jpeg')).toBe('jpeg')
    expect(parsePictureContentType('IMAGE/PNG; charset=binary')).toBe('png')

    for (const bad of [null, '', 'image/webp', 'image/gif', 'image/svg+xml', 'application/octet-stream']) {
      await expectMarketError(() => parsePictureContentType(bad), 400, 'invalid')
    }
  })

  it('decodes valid JPEG and PNG (including transparent PNG) and builds <= 480px JPEG preview', async () => {
    const jpg = await makeCleanJpeg(1200, 800)
    const jpgResult = await decodeAndBuildPicturePreview(jpg, 'jpeg')
    expect(jpgResult.width).toBe(1200)
    expect(jpgResult.height).toBe(800)
    expect(jpgResult.format).toBe('jpeg')
    const jpgPreviewMeta = await sharp(jpgResult.previewBytes).metadata()
    expect(jpgPreviewMeta.format).toBe('jpeg')
    expect(jpgPreviewMeta.width).toBe(MARKET_PICTURE_PREVIEW_MAX_SIDE)
    expect(jpgPreviewMeta.height).toBe(320)
    // Preview itself must be plain single-scan baseline SOF0 JPEG without metadata.
    expect(validatePictureContainer(jpgResult.previewBytes, 'jpeg')).toEqual({
      width: MARKET_PICTURE_PREVIEW_MAX_SIDE,
      height: 320,
    })

    // Grayscale (1-component, id=1) baseline JPEG is also valid.
    const grayJpg = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 90, g: 90, b: 90 } },
    })
      .toColourspace('b-w')
      .jpeg({ quality: 80, progressive: false })
      .toBuffer()
    const grayRes = await decodeAndBuildPicturePreview(grayJpg, 'jpeg')
    expect(grayRes.width).toBe(64)
    expect(grayRes.height).toBe(64)
    expect(validatePictureContainer(grayRes.previewBytes, 'jpeg')).toEqual({
      width: 64,
      height: 64,
    })

    const png = await makeCleanPng(64, 32, true)
    const pngResult = await decodeAndBuildPicturePreview(png, 'png')
    expect(pngResult.width).toBe(64)
    expect(pngResult.height).toBe(32)
    expect(pngResult.format).toBe('png')
    const pngPreviewMeta = await sharp(pngResult.previewBytes).metadata()
    expect(pngPreviewMeta.format).toBe('png')
    expect(pngPreviewMeta.width).toBe(64)
    expect(pngPreviewMeta.height).toBe(32)
    expect(pngPreviewMeta.hasAlpha).toBe(true)
    expect(pngPreviewMeta.isPalette).toBe(true)
    expect((await sharp(pngResult.previewBytes).stats()).isOpaque).toBe(false)
    expect(validatePictureContainer(pngResult.previewBytes, 'png')).toEqual({
      width: 64,
      height: 32,
    })

    // Fully opaque RGBA PNG (hasAlpha=true, every pixel alpha=255) gets baseline JPEG preview.
    const opaqueRgbaPng = stripPngToAllowedChunks(
      await sharp({
        create: { width: 64, height: 32, channels: 4, background: { r: 40, g: 80, b: 120, alpha: 1 } },
      })
        .png()
        .toBuffer(),
    )
    const opaqueRgbaResult = await decodeAndBuildPicturePreview(opaqueRgbaPng, 'png')
    const opaqueRgbaPreviewMeta = await sharp(opaqueRgbaResult.previewBytes).metadata()
    expect(opaqueRgbaPreviewMeta.format).toBe('jpeg')
    expect(validatePictureContainer(opaqueRgbaResult.previewBytes, 'jpeg')).toEqual({
      width: 64,
      height: 32,
    })

    // Exact boundary sides (16 px and 1600 px) pass.
    const minPng = await makeCleanPng(MARKET_PICTURE_MIN_SIDE, MARKET_PICTURE_MIN_SIDE)
    expect((await decodeAndBuildPicturePreview(minPng, 'png')).width).toBe(16)
    const maxJpg = await makeCleanJpeg(MARKET_PICTURE_MAX_SIDE, 100)
    expect((await decodeAndBuildPicturePreview(maxJpg, 'jpeg')).width).toBe(1600)
    expect(MARKET_PICTURE_MAX_BYTES).toBe(1024 * 1024)
  })

  it('rejects lying Content-Type header (PNG sent as JPEG and JPEG sent as PNG)', async () => {
    const jpg = await makeCleanJpeg(64, 64)
    const png = await makeCleanPng(64, 64)

    await expectMarketError(() => decodeAndBuildPicturePreview(png, 'jpeg'), 400, 'invalid')
    await expectMarketError(() => decodeAndBuildPicturePreview(jpg, 'png'), 400, 'invalid')
  })

  it('rejects dimensions outside [16, 1600] (15 px and 1601 px)', async () => {
    const tooSmall = await makeCleanPng(15, 64)
    const tooLarge = await makeCleanJpeg(1601, 64)

    await expectMarketError(() => decodeAndBuildPicturePreview(tooSmall, 'png'), 400, 'invalid')
    await expectMarketError(() => decodeAndBuildPicturePreview(tooLarge, 'jpeg'), 400, 'invalid')
  })

  it('rejects animated PNG (acTL/fcTL/fdAT)', async () => {
    const png = await makeCleanPng(32, 32)
    const acTlData = Buffer.alloc(8)
    acTlData.writeUInt32BE(2, 0) // 2 frames
    acTlData.writeUInt32BE(0, 4) // loop forever
    const apng = insertPngChunkBeforeIend(png, pngChunk('acTL', acTlData))

    await expectMarketError(() => decodeAndBuildPicturePreview(apng, 'png'), 400, 'invalid')
  })

  it('rejects truncated JPEG and trailing bytes after JPEG EOI / PNG IEND', async () => {
    const jpg = await makeCleanJpeg(64, 64)
    const truncatedJpg = jpg.subarray(0, jpg.length - 10)
    const trailingJpg = Buffer.concat([jpg, Buffer.from('extra-payload')])

    await expectMarketError(() => decodeAndBuildPicturePreview(truncatedJpg, 'jpeg'), 400, 'invalid')
    await expectMarketError(() => decodeAndBuildPicturePreview(trailingJpg, 'jpeg'), 400, 'invalid')

    const png = await makeCleanPng(64, 64)
    const trailingPng = Buffer.concat([png, Buffer.from([0x00])])
    await expectMarketError(() => decodeAndBuildPicturePreview(trailingPng, 'png'), 400, 'invalid')

    // Corrupt PNG IDAT payload (valid header/IEND, corrupt zlib stream) fails full sharp decode.
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(32, 0)
    ihdr.writeUInt32BE(32, 4)
    ihdr[8] = 8
    ihdr[9] = 2
    const corruptPng = Buffer.concat([
      sig,
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', Buffer.from([0x78, 0x9c, 0xff, 0xff, 0x00, 0x00])),
      pngChunk('IEND', Buffer.alloc(0)),
    ])
    await expectMarketError(() => decodeAndBuildPicturePreview(corruptPng, 'png'), 400, 'invalid')
  })

  it('rejects non-baseline or non-single-interleaved-scan JPEGs (progressive SOF2, CMYK, non-8-bit, bad component ids, multi-scan)', async () => {
    // Progressive JPEG (SOF2) -> 400 invalid.
    const progressiveJpg = await sharp({
      create: { width: 120, height: 80, channels: 3, background: { r: 30, g: 140, b: 210 } },
    })
      .jpeg({ quality: 80, progressive: true })
      .toBuffer()
    await expectMarketError(
      () => decodeAndBuildPicturePreview(progressiveJpg, 'jpeg'),
      400,
      'invalid',
    )

    // 4-component CMYK JPEG -> 400 invalid.
    const cmykJpg = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } },
    })
      .toColourspace('cmyk')
      .jpeg({ quality: 80, progressive: false })
      .toBuffer()
    await expectMarketError(() => decodeAndBuildPicturePreview(cmykJpg, 'jpeg'), 400, 'invalid')

    // Helper to patch SOF0 / SOS inside a valid baseline RGB JPEG.
    const baseJpg = await makeCleanJpeg(64, 64)
    const findMarker = (buf: Buffer, target: number): number => {
      let off = 2
      while (off < buf.length) {
        while (buf[off] === 0xff) off++
        const m = buf[off++]
        if (m === target) return off
        if (m === 0xd9) break
        const len = buf.readUInt16BE(off)
        off += len
        if (m === 0xda) break
      }
      throw new Error(`Marker 0x${target.toString(16)} not found`)
    }

    // 12-bit precision in SOF0 -> 400 invalid.
    const prec12 = Buffer.from(baseJpg)
    const sofOff = findMarker(prec12, 0xc0)
    prec12[sofOff + 2] = 12
    await expectMarketError(() => validatePictureContainer(prec12, 'jpeg'), 400, 'invalid')

    // Non-1,2,3 component IDs (RGB 'R','G','B' = 82,71,66) in SOF0 + SOS -> 400 invalid.
    const rgbIds = Buffer.from(baseJpg)
    const sofOff2 = findMarker(rgbIds, 0xc0)
    const sosOff2 = findMarker(rgbIds, 0xda)
    rgbIds[sofOff2 + 8] = 82
    rgbIds[sofOff2 + 11] = 71
    rgbIds[sofOff2 + 14] = 66
    rgbIds[sosOff2 + 3] = 82
    rgbIds[sosOff2 + 5] = 71
    rgbIds[sosOff2 + 7] = 66
    await expectMarketError(() => validatePictureContainer(rgbIds, 'jpeg'), 400, 'invalid')

    // Non-interleaved multi-scan baseline JPEG (SOS with ns=1 instead of 3, followed by 2nd SOS) -> 400 invalid.
    const sosOff3 = findMarker(baseJpg, 0xda)
    const headBeforeSos = baseJpg.subarray(0, sosOff3 - 2)
    const singleCompSos = (compId: number) =>
      Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, compId, 0x00, 0x00, 0x3f, 0x00, 0x00])
    const multiScanJpg = Buffer.concat([
      headBeforeSos,
      singleCompSos(1),
      singleCompSos(2),
      singleCompSos(3),
      Buffer.from([0xff, 0xd9]),
    ])
    await expectMarketError(() => validatePictureContainer(multiScanJpg, 'jpeg'), 400, 'invalid')
  })

  it('rejects JPEG with EXIF GPS location, XMP, or IPTC and PNG with eXIf/XMP chunks', async () => {
    const jpgWithExif = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .withExif({
        IFD0: { Make: 'TestPhone', Model: 'Model X' },
        IFD3: { GPSLatitudeRef: 'N', GPSLongitudeRef: 'E' },
      })
      .jpeg({ quality: 80 })
      .toBuffer()

    await expectMarketError(() => decodeAndBuildPicturePreview(jpgWithExif, 'jpeg'), 400, 'invalid')

    // EXIF Orientation metadata alone is also refused.
    const jpgWithOrientation = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .withExif({ IFD0: { Orientation: '6' } })
      .jpeg({ quality: 80, progressive: false })
      .toBuffer()
    await expectMarketError(
      () => decodeAndBuildPicturePreview(jpgWithOrientation, 'jpeg'),
      400,
      'invalid',
    )

    // PNG with eXIf chunk
    const png = await makeCleanPng(64, 64)
    const pngWithExif = insertPngChunkBeforeIend(png, pngChunk('eXIf', Buffer.from('II*\0\x08\0\0\0')))
    await expectMarketError(() => decodeAndBuildPicturePreview(pngWithExif, 'png'), 400, 'invalid')

    // PNG with XMP iTXt chunk
    const xmpData = Buffer.concat([
      Buffer.from('XML:com.adobe.xmp\0\0\0\0\0<x:xmpmeta/>', 'utf8'),
    ])
    const pngWithXmp = insertPngChunkBeforeIend(png, pngChunk('iTXt', xmpData))
    await expectMarketError(() => decodeAndBuildPicturePreview(pngWithXmp, 'png'), 400, 'invalid')
  })

  it('rejects decompression bomb PNG without allocating huge memory', async () => {
    const bomb = makeDecompressionBombPng(50000, 50000)
    await expectMarketError(() => validatePictureContainer(bomb, 'png'), 400, 'invalid')
    await expectMarketError(() => decodeAndBuildPicturePreview(bomb, 'png'), 400, 'invalid')
  })

  it('serializes decodes one at a time and returns 503 when the decode queue is full', async () => {
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let inFlight = 0
    let maxInFlight = 0

    const first = runQueuedPictureDecode(async () => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await firstGate
      inFlight--
      return 'first'
    })

    // Fill the wait queue to capacity.
    const queued: Array<Promise<string>> = []
    for (let i = 0; i < MARKET_PICTURE_DECODE_QUEUE_MAX; i++) {
      queued.push(
        runQueuedPictureDecode(async () => {
          inFlight++
          maxInFlight = Math.max(maxInFlight, inFlight)
          await Promise.resolve()
          inFlight--
          return `q${i}`
        }),
      )
    }

    // One more must fail immediately with 503 unavailable.
    await expectMarketError(
      () => runQueuedPictureDecode(async () => 'overflow'),
      503,
      'unavailable',
    )

    releaseFirst()
    expect(await first).toBe('first')
    expect(await Promise.all(queued)).toEqual(
      Array.from({ length: MARKET_PICTURE_DECODE_QUEUE_MAX }, (_, i) => `q${i}`),
    )
    expect(maxInFlight).toBe(1)
  })

  it('enforces strict PNG chunk and JPEG segment allowlists (rejects zTXt/iCCP bombs, polyglots, COM, ICC, pHYs, tIME)', async () => {
    const cleanPng = await makeCleanPng(32, 32)
    // Allowed ancillary chunks (sRGB, gAMA) pass.
    const pngWithSrgb = insertPngChunkBeforeIend(cleanPng, pngChunk('sRGB', Buffer.from([0])))
    expect(validatePictureContainer(pngWithSrgb, 'png')).toEqual({ width: 32, height: 32 })

    // Disallowed PNG chunks: zTXt bomb, tEXt comment, iCCP profile, tIME, bKGD, pHYs, unknown private chunk.
    const ztxtBomb = pngChunk(
      'zTXt',
      Buffer.concat([Buffer.from('Comment\0\0', 'latin1'), deflateSync(Buffer.alloc(1024 * 1024))]),
    )
    const textHtml = pngChunk('tEXt', Buffer.from('Comment\0<script>alert(1)</script>', 'latin1'))
    const iccpBomb = pngChunk(
      'iCCP',
      Buffer.concat([Buffer.from('icc\0\0', 'latin1'), deflateSync(Buffer.alloc(512 * 1024))]),
    )
    const timeChunk = pngChunk('tIME', Buffer.from([0x07, 0xeb, 0x01, 0x02, 0x00, 0x00, 0x00]))
    const physChunk = pngChunk('pHYs', Buffer.from([0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1]))
    const bkgdChunk = pngChunk('bKGD', Buffer.from([0, 0, 0, 0, 0, 0]))
    const polyChunk = pngChunk('pOly', Buffer.from('PK\x03\x04<html>polyglot</html>', 'latin1'))

    for (const badChunk of [ztxtBomb, textHtml, iccpBomb, timeChunk, physChunk, bkgdChunk, polyChunk]) {
      const badPng = insertPngChunkBeforeIend(cleanPng, badChunk)
      await expectMarketError(() => validatePictureContainer(badPng, 'png'), 400, 'invalid')
    }

    const cleanJpg = await makeCleanJpeg(32, 32)
    // Allowed APP0 (JFIF) passes.
    const jfifPayload = Buffer.from([
      0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    ])
    const jpgWithApp0 = insertJpegSegmentAfterSoi(cleanJpg, 0xe0, jfifPayload)
    expect(validatePictureContainer(jpgWithApp0, 'jpeg')).toEqual({ width: 32, height: 32 })

    // Disallowed JPEG segments: COM (0xFE), APP2 ICC (0xE2), APP14 Adobe (0xEE), standalone TEM (0x01).
    const jpgWithCom = insertJpegSegmentAfterSoi(cleanJpg, 0xfe, Buffer.from('<script>x</script>'))
    const jpgWithIcc = insertJpegSegmentAfterSoi(
      cleanJpg,
      0xe2,
      Buffer.concat([Buffer.from('ICC_PROFILE\0\x01\x01', 'latin1'), Buffer.alloc(16)]),
    )
    const jpgWithApp14 = insertJpegSegmentAfterSoi(cleanJpg, 0xee, Buffer.from('Adobe\0\x64\0\0\0\0\0'))
    const jpgWithTem = Buffer.concat([cleanJpg.subarray(0, 2), Buffer.from([0xff, 0x01]), cleanJpg.subarray(2)])

    for (const badJpg of [jpgWithCom, jpgWithIcc, jpgWithApp14, jpgWithTem]) {
      await expectMarketError(() => validatePictureContainer(badJpg, 'jpeg'), 400, 'invalid')
    }
  })

  it('aborts stalled readLimitedBytes when timeoutMs is set and removes aborted waiters from decode queue', async () => {
    // 1. Stalled body stream times out when timeoutMs is provided.
    const stalledStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([0xff, 0xd8]))
        // Never closes or sends more bytes.
      },
    })
    const stalledReq = new Request('http://localhost/api/market/pictures', {
      method: 'POST',
      body: stalledStream,
      ...({ duplex: 'half' } as Record<string, unknown>),
    })
    const readWithTimeout = readLimitedBytes(stalledReq, 1024, { timeoutMs: 50 })
    const outcome = await Promise.race([
      readWithTimeout
        .then(() => ({ kind: 'ok' as const }))
        .catch((err) => ({ kind: 'err' as const, err })),
      new Promise<{ kind: 'hung' }>((resolve) => setTimeout(() => resolve({ kind: 'hung' }), 300)),
    ])
    expect(outcome.kind).toBe('err')
    if (outcome.kind === 'err') {
      expect((outcome.err as { status?: number }).status).toBe(408)
    }

    // 1b. Stalled body stream aborts immediately when signal aborts (without waiting for timeoutMs).
    const abortCtrlRead = new AbortController()
    let readChunk1 = false
    let resolvePull2!: () => void
    const pull2Gate = new Promise<void>((resolve) => {
      resolvePull2 = resolve
    })
    let cancelledOnAbort = false
    const abortableStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!readChunk1) {
          readChunk1 = true
          controller.enqueue(new Uint8Array([0xff, 0xd8]))
          return
        }
        resolvePull2()
      },
      cancel() {
        cancelledOnAbort = true
      },
    })
    const abortableReq = new Request('http://localhost/api/market/pictures', {
      method: 'POST',
      body: abortableStream,
      ...({ duplex: 'half' } as Record<string, unknown>),
    })
    const abortedReadPromise = readLimitedBytes(abortableReq, 1024, {
      timeoutMs: 30_000,
      signal: abortCtrlRead.signal,
    })
    await pull2Gate
    abortCtrlRead.abort()
    await expect(abortedReadPromise).rejects.toBeInstanceOf(RequestBodyAbortedError)
    expect(cancelledOnAbort).toBe(true)
    expect(abortableStream.locked).toBe(false)

    // 2. Aborting a queued waiter immediately frees its slot and skips its callback.
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const first = runQueuedPictureDecode(async () => {
      await firstGate
      return 'first'
    })

    const queuedRun = runQueuedPictureDecode as <T>(
      fn: () => Promise<T>,
      signal?: AbortSignal,
    ) => Promise<T>

    const abortCtrl = new AbortController()
    let abortedCallbackRan = false
    const waiters: Array<Promise<string>> = []
    for (let i = 0; i < MARKET_PICTURE_DECODE_QUEUE_MAX; i++) {
      if (i === 1) {
        waiters.push(
          queuedRun(async () => {
            abortedCallbackRan = true
            return 'aborted'
          }, abortCtrl.signal),
        )
      } else {
        waiters.push(queuedRun(async () => `w${i}`))
      }
    }

    abortCtrl.abort()
    await expectMarketError(() => waiters[1], 499, 'aborted')

    // Because waiter #1 was removed immediately on abort, a new waiter must be accepted (not 503).
    const replacement = queuedRun(async () => 'replacement')

    releaseFirst()
    expect(await first).toBe('first')
    expect(await waiters[0]).toBe('w0')
    expect(await waiters[2]).toBe('w2')
    expect(await waiters[3]).toBe('w3')
    expect(await replacement).toBe('replacement')
    expect(abortedCallbackRan).toBe(false)
  })
})
