import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import {
  getUserCloudLimits,
  maxStoredSchemeVersions,
  packageLimitForKind,
} from '@/lib/cloudLimits'
import { InvalidJsonBodyError, RequestBodyTooLargeError } from '@/lib/limitedJsonBody'
import { deleteObject, headObject } from '@/lib/objectStorage'
import {
  cloudLimitErrorMessage,
  isJsonObject,
  lockSchemePackages,
  NO_STORE_HEADERS,
  parseSchemePackageId,
  schemeSyncError,
  schemeSyncSession,
} from '@/lib/schemeSync'

const MAX_COMPLETE_BODY_BYTES = 4 * 1024

async function readOptionalCompleteBody(request: NextRequest): Promise<{ replaces?: number | null }> {
  const declared = request.headers.get('content-length')
  if (declared !== null) {
    const parsed = Number(declared)
    if (Number.isFinite(parsed) && parsed > MAX_COMPLETE_BODY_BYTES) {
      throw new RequestBodyTooLargeError()
    }
    if (parsed === 0) return {}
  }

  if (!request.body) return {}
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > MAX_COMPLETE_BODY_BYTES) {
        await reader.cancel().catch(() => undefined)
        throw new RequestBodyTooLargeError()
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  if (total === 0) return {}
  const rawText = Buffer.concat(chunks, total).toString('utf8').trim()
  if (!rawText) return {}

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new InvalidJsonBodyError()
  }
  if (!isJsonObject(parsed)) {
    throw new InvalidJsonBodyError()
  }

  if (!('replaces' in parsed) || parsed.replaces === undefined) {
    return {}
  }
  if (parsed.replaces === null) {
    return { replaces: null }
  }
  if (
    typeof parsed.replaces === 'number'
    && Number.isInteger(parsed.replaces)
    && parsed.replaces > 0
    && parsed.replaces <= 2_147_483_647
  ) {
    return { replaces: parsed.replaces }
  }
  throw new InvalidJsonBodyError('replaces 参数无效')
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { session, response } = await schemeSyncSession(true)
    if (response) return response
    const id = parseSchemePackageId((await params).id)
    if (id === null) {
      return NextResponse.json({ error: '方案包不存在' }, { status: 404, headers: NO_STORE_HEADERS })
    }

    const { replaces } = await readOptionalCompleteBody(request)

    const outcome = await prisma.$transaction(async tx => {
      await lockSchemePackages(tx, session.id)
      const record = await tx.schemePackage.findUnique({ where: { id } })
      if (!record || record.userId !== session.id) {
        return {
          response: NextResponse.json({ error: '方案包不存在' }, { status: 404, headers: NO_STORE_HEADERS }),
          replacedStorageKeys: [] as string[],
        }
      }
      if (record.status === 'READY') {
        return {
          response: NextResponse.json({ id, status: 'READY' }, { headers: NO_STORE_HEADERS }),
          replacedStorageKeys: [] as string[],
        }
      }
      const object = await headObject(record.storageKey)
      if (!object || object.size !== record.size || object.sha256 !== record.sha256) {
        if (object) await deleteObject(record.storageKey)
        return {
          response: NextResponse.json(
            { error: '方案包大小或校验和不匹配，请重新上传' },
            { status: 400, headers: NO_STORE_HEADERS },
          ),
          replacedStorageKeys: [] as string[],
        }
      }

      const kind = record.kind ?? 'scheme'
      const [readyRows, { limits }] = await Promise.all([
        tx.schemePackage.findMany({
          where: { userId: session.id, kind, status: 'READY' },
          select: { id: true, schemeKey: true, storageKey: true },
          orderBy: [{ createAt: 'desc' }, { id: 'desc' }],
        }),
        getUserCloudLimits(session.id, tx),
      ])

      const distinctKeys = new Set(readyRows.map(row => row.schemeKey))
      const used = distinctKeys.size
      const limit = packageLimitForKind(limits, kind)

      if (kind === 'theme' || kind === 'keyboard') {
        const existingForKey = readyRows.filter(row => row.schemeKey === record.schemeKey)
        const currentId = existingForKey[0]?.id ?? null
        const expectedReplaces = replaces === undefined ? null : replaces
        if (currentId !== expectedReplaces) {
          return {
            response: NextResponse.json(
              { error: '云端已有更新版本，请先刷新后再试', currentId },
              { status: 409, headers: NO_STORE_HEADERS },
            ),
            replacedStorageKeys: [] as string[],
          }
        }
        if (currentId === null && used >= limit) {
          return {
            response: NextResponse.json(
              { error: cloudLimitErrorMessage(kind, limit), code: 'cloud_limit', kind, used, limit },
              { status: 403, headers: NO_STORE_HEADERS },
            ),
            replacedStorageKeys: [] as string[],
          }
        }

        await tx.schemePackage.update({ where: { id }, data: { status: 'READY' } })
        if (existingForKey.length > 0) {
          await tx.schemePackage.deleteMany({
            where: { id: { in: existingForKey.map(row => row.id) } },
          })
        }
        return {
          response: NextResponse.json({ id, status: 'READY' }, { headers: NO_STORE_HEADERS }),
          replacedStorageKeys: existingForKey.map(row => row.storageKey),
        }
      }

      if (!distinctKeys.has(record.schemeKey) && used >= limit) {
        return {
          response: NextResponse.json(
            { error: cloudLimitErrorMessage('scheme', limit), code: 'cloud_limit', kind: 'scheme', used, limit },
            { status: 403, headers: NO_STORE_HEADERS },
          ),
          replacedStorageKeys: [] as string[],
        }
      }

      const maxVersions = maxStoredSchemeVersions(limit, used)
      if (readyRows.length >= maxVersions) {
        return {
          response: NextResponse.json(
            { error: `每个用户当前最多保存 ${maxVersions} 个方案历史版本` },
            { status: 400, headers: NO_STORE_HEADERS },
          ),
          replacedStorageKeys: [] as string[],
        }
      }

      await tx.schemePackage.update({ where: { id }, data: { status: 'READY' } })
      return {
        response: NextResponse.json({ id, status: 'READY' }, { headers: NO_STORE_HEADERS }),
        replacedStorageKeys: [] as string[],
      }
    }, { timeout: 25_000 })

    if (outcome.replacedStorageKeys.length > 0) {
      await Promise.allSettled(outcome.replacedStorageKeys.map(storageKey => deleteObject(storageKey)))
    }

    return outcome.response
  } catch (error) {
    return schemeSyncError(error, 502)
  }
}
