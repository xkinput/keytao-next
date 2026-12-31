import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getUserCloudLimits } from '@/lib/cloudLimits'
import {
  decryptInputMemory,
  encryptInputMemory,
  getInputMemoryKey,
  InputMemoryDecryptError,
  InputMemoryKeyMissingError,
  verifyInputMemoryDecryptable,
} from '@/lib/inputMemoryCrypto'
import {
  DEFAULT_BODY_READ_TIMEOUT_MS,
  InputMemoryEntryLimitError,
  InputMemoryFormatError,
  MAX_GZIP_BYTES,
  parseInputMemoryGzip,
  readLimitedBinaryBody,
} from '@/lib/inputMemoryFormat'
import {
  acquireInputMemoryPutSlot,
  formatInputMemoryMeta,
  INPUT_MEMORY_CONCURRENCY_RETRY_AFTER_SEC,
  inputMemoryError,
  inputMemorySession,
  noStoreJson,
  releaseInputMemoryPutSlot,
} from '@/lib/inputMemoryHttp'
import { lockSchemePackages } from '@/lib/schemeSync'

function parseMemoryBaseHeader(value: string | null): number | null {
  if (value === null) return null
  const trimmed = value.trim()
  if (!/^(?:0|[1-9]\d*)$/.test(trimmed)) return null
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 2_147_483_647 ? parsed : null
}

export async function GET() {
  try {
    const { session, response } = await inputMemorySession()
    if (response) return response

    const key = getInputMemoryKey()
    if (!key) {
      return noStoreJson({ error: '输入记忆服务未配置' }, { status: 503 })
    }

    const row = await prisma.userInputMemory.findUnique({
      where: { userId: session.id },
      select: { revision: true, content: true },
    })
    if (!row || !row.content) {
      return noStoreJson({ error: '暂无输入记忆' }, { status: 404 })
    }

    const plaintextGzip = decryptInputMemory(row.content, session.id, key)
    return new NextResponse(
      new Uint8Array(plaintextGzip.buffer, plaintextGzip.byteOffset, plaintextGzip.byteLength),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/gzip',
          'Content-Length': String(plaintextGzip.byteLength),
          'X-Memory-Revision': String(row.revision),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      },
    )
  } catch (error) {
    if (error instanceof InputMemoryKeyMissingError) {
      return noStoreJson({ error: '输入记忆服务未配置' }, { status: 503 })
    }
    if (error instanceof InputMemoryDecryptError) {
      return noStoreJson({ error: '输入记忆暂不可读取' }, { status: 503 })
    }
    return inputMemoryError(error)
  }
}

export async function PUT(request: NextRequest) {
  let slotUserId: number | null = null
  try {
    const { session, response } = await inputMemorySession()
    if (response) return response

    const key = getInputMemoryKey()
    if (!key) {
      return noStoreJson({ error: '输入记忆服务未配置' }, { status: 503 })
    }

    const baseRevision = parseMemoryBaseHeader(request.headers.get('x-memory-base'))
    if (baseRevision === null) {
      return noStoreJson({ error: '缺少或无效的 X-Memory-Base 请求头' }, { status: 400 })
    }

    if (!acquireInputMemoryPutSlot(session.id)) {
      return noStoreJson(
        { error: '输入记忆正在同步，请稍后重试' },
        {
          status: 429,
          headers: { 'Retry-After': String(INPUT_MEMORY_CONCURRENCY_RETRY_AFTER_SEC) },
        },
      )
    }
    slotUserId = session.id

    const [{ limits: preLimits }, preExisting] = await Promise.all([
      getUserCloudLimits(session.id),
      prisma.userInputMemory.findUnique({
        where: { userId: session.id },
        select: { count: true },
      }),
    ])
    const preLimit = preLimits.memoryEntries
    const preAllowed = Math.max(preLimit, preExisting?.count ?? 0)

    let gzipBody: Buffer | null = await readLimitedBinaryBody(
      request,
      MAX_GZIP_BYTES,
      DEFAULT_BODY_READ_TIMEOUT_MS,
    )
    let parsed
    try {
      parsed = await parseInputMemoryGzip(gzipBody, { maxEntries: preAllowed })
    } catch (error) {
      if (error instanceof InputMemoryEntryLimitError) {
        return noStoreJson(
          {
            error: '输入记忆词条超出额度上限',
            limit: preLimit,
            allowed: preAllowed,
            count: error.count,
          },
          { status: 413 },
        )
      }
      throw error
    }

    const gzipBytesLength = gzipBody.byteLength
    const encryptedBuf = encryptInputMemory(gzipBody, session.id, key)
    gzipBody = null
    const encrypted = new Uint8Array(
      encryptedBuf.buffer,
      encryptedBuf.byteOffset,
      encryptedBuf.byteLength,
    )

    return await prisma.$transaction(async tx => {
      await lockSchemePackages(tx, session.id)
      const now = new Date()
      const [existing, { limits }] = await Promise.all([
        tx.userInputMemory.findUnique({
          where: { userId: session.id },
          select: { revision: true, count: true, clearedAt: true, content: true },
        }),
        getUserCloudLimits(session.id, tx, now),
      ])

      if (existing?.content) {
        verifyInputMemoryDecryptable(existing.content, session.id, key)
      }

      const currentRevision = existing?.revision ?? 0
      if (baseRevision !== currentRevision) {
        return noStoreJson({ error: '云端已有更新版本', revision: currentRevision }, { status: 409 })
      }

      const limit = limits.memoryEntries
      const allowed = Math.max(limit, existing?.count ?? 0)
      if (parsed.count > allowed) {
        return noStoreJson(
          { error: '输入记忆词条超出额度上限', limit, allowed, count: parsed.count },
          { status: 413 },
        )
      }

      const nextRevision = currentRevision + 1
      const row = await tx.userInputMemory.upsert({
        where: { userId: session.id },
        create: {
          userId: session.id,
          revision: nextRevision,
          count: parsed.count,
          bytes: gzipBytesLength,
          content: encrypted,
          updatedAt: now,
          clearedAt: null,
        },
        update: {
          revision: nextRevision,
          count: parsed.count,
          bytes: gzipBytesLength,
          content: encrypted,
          updatedAt: now,
        },
        select: { revision: true, count: true, bytes: true, updatedAt: true, clearedAt: true },
      })

      return noStoreJson(formatInputMemoryMeta(row, limit))
    }, { timeout: 15_000 })
  } catch (error) {
    if (error instanceof InputMemoryFormatError) {
      return noStoreJson(
        { error: error.message },
        { status: error.reason === 'body_timeout' ? 408 : 400 },
      )
    }
    if (error instanceof InputMemoryKeyMissingError) {
      return noStoreJson({ error: '输入记忆服务未配置' }, { status: 503 })
    }
    if (error instanceof InputMemoryDecryptError) {
      return noStoreJson({ error: '输入记忆暂不可读取' }, { status: 503 })
    }
    return inputMemoryError(error)
  } finally {
    if (slotUserId !== null) {
      releaseInputMemoryPutSlot(slotUserId)
    }
  }
}
