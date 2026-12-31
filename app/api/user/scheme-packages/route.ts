import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import {
  getUserCloudLimits,
  isCloudPackageKind,
  maxStoredSchemeVersions,
  PACKAGE_MAX_BYTES,
  packageLimitForKind,
  type CloudPackageKind,
} from '@/lib/cloudLimits'
import { readLimitedJson } from '@/lib/limitedJsonBody'
import { presignPut } from '@/lib/objectStorage'
import {
  cloudLimitErrorMessage,
  enqueueStorageDeletions,
  isJsonObject,
  lockSchemePackages,
  MAX_PENDING_PACKAGES,
  NO_STORE_HEADERS,
  PACKAGE_UPLOAD_RETENTION_MS,
  schemePackageSelect,
  schemeSyncError,
  schemeSyncSession,
  sweepDueStorageDeletions,
  uploadWindowEnd,
} from '@/lib/schemeSync'

function parseQueryKind(request: NextRequest): CloudPackageKind | null {
  const raw = request.nextUrl.searchParams.get('kind')
  if (raw === null || raw === '') return 'scheme'
  return isCloudPackageKind(raw) ? raw : null
}

export async function GET(request: NextRequest) {
  try {
    const { session, response } = await schemeSyncSession(true)
    if (response) return response

    const kind = parseQueryKind(request)
    if (!kind) {
      return NextResponse.json({ error: '同步类型无效' }, { status: 400, headers: NO_STORE_HEADERS })
    }

    const packages = await prisma.schemePackage.findMany({
      where: { userId: session.id, kind, status: 'READY' },
      select: schemePackageSelect,
      orderBy: { createAt: 'desc' },
    })
    return NextResponse.json({ packages }, { headers: NO_STORE_HEADERS })
  } catch (error) {
    return schemeSyncError(error)
  }
}

export async function POST(request: NextRequest) {
  try {
    const { session, response } = await schemeSyncSession(true)
    if (response) return response

    const body = await readLimitedJson(request, 8 * 1024)
    if (!isJsonObject(body)) {
      return NextResponse.json({ error: '请求格式错误' }, { status: 400, headers: NO_STORE_HEADERS })
    }
    const { kind: rawKind, schemeKey, name, version, size, sha256 } = body
    const kind: CloudPackageKind | null = rawKind === undefined
      ? 'scheme'
      : isCloudPackageKind(rawKind) ? rawKind : null
    if (!kind) {
      return NextResponse.json({ error: '同步类型无效' }, { status: 400, headers: NO_STORE_HEADERS })
    }

    const maxKeyLen = kind === 'scheme' ? 40 : 80
    const maxSize = PACKAGE_MAX_BYTES[kind]
    if (typeof schemeKey !== 'string' || !schemeKey.trim() || schemeKey.length > maxKeyLen ||
        typeof name !== 'string' || !name.trim() || name.length > 100 ||
        (version !== undefined && typeof version !== 'string') ||
        typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > maxSize ||
        typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)) {
      return NextResponse.json({ error: '方案包参数无效' }, { status: 400, headers: NO_STORE_HEADERS })
    }

    const trimmedKey = schemeKey.trim()
    const trimmedName = name.trim()

    const resultResponse = await prisma.$transaction(async tx => {
      await lockSchemePackages(tx, session.id)
      const expiredWhere = {
        userId: session.id,
        status: 'PENDING' as const,
        createAt: { lt: new Date(Date.now() - PACKAGE_UPLOAD_RETENTION_MS) },
      }
      const expired = await tx.schemePackage.findMany({
        where: expiredWhere,
        select: { id: true, storageKey: true, createAt: true },
      })
      if (expired.length > 0) {
        await enqueueStorageDeletions(
          tx,
          expired.map(record => ({
            storageKey: record.storageKey,
            deleteAfter: uploadWindowEnd(record.createAt),
          })),
        )
        await tx.schemePackage.deleteMany({
          where: { id: { in: expired.map(record => record.id) } },
        })
      }

      const [pending, readyRows, { limits }] = await Promise.all([
        tx.schemePackage.count({ where: { userId: session.id, status: 'PENDING' } }),
        tx.schemePackage.findMany({
          where: { userId: session.id, kind, status: 'READY' },
          select: { schemeKey: true },
        }),
        getUserCloudLimits(session.id, tx),
      ])

      if (pending >= MAX_PENDING_PACKAGES) {
        return NextResponse.json(
          { error: `最多同时上传 ${MAX_PENDING_PACKAGES} 个文件` },
          { status: 400, headers: NO_STORE_HEADERS },
        )
      }

      const distinctKeys = new Set(readyRows.map(row => row.schemeKey))
      const used = distinctKeys.size
      const limit = packageLimitForKind(limits, kind)
      if (!distinctKeys.has(trimmedKey) && used >= limit) {
        return NextResponse.json(
          { error: cloudLimitErrorMessage(kind, limit), code: 'cloud_limit', kind, used, limit },
          { status: 403, headers: NO_STORE_HEADERS },
        )
      }

      if (kind === 'scheme') {
        const maxVersions = maxStoredSchemeVersions(limit, used)
        if (readyRows.length >= maxVersions) {
          return NextResponse.json(
            { error: `每个用户当前最多保存 ${maxVersions} 个方案历史版本` },
            { status: 400, headers: NO_STORE_HEADERS },
          )
        }
      }

      const storageKey = `scheme-packages/${session.id}/${randomUUID()}.zip`
      const upload = await presignPut(storageKey, { contentLength: size, sha256 })
      const record = await tx.schemePackage.create({
        data: {
          userId: session.id,
          kind,
          schemeKey: trimmedKey,
          name: trimmedName,
          version,
          size,
          sha256: sha256.toLowerCase(),
          storageKey,
          status: 'PENDING',
        },
        select: { id: true },
      })
      return NextResponse.json(
        { id: record.id, uploadUrl: upload.url, headers: upload.headers },
        { status: 201, headers: NO_STORE_HEADERS },
      )
    }, { timeout: 15_000 })

    await sweepDueStorageDeletions().catch(() => undefined)
    return resultResponse
  } catch (error) {
    return schemeSyncError(error)
  }
}
