import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { presignGet } from '@/lib/objectStorage'
import {
  enqueueStorageDeletions,
  lockSchemePackages,
  NO_STORE_HEADERS,
  parseSchemePackageId,
  schemeSyncError,
  schemeSyncSession,
  sweepDueStorageDeletions,
  uploadWindowEnd,
} from '@/lib/schemeSync'

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { session, response } = await schemeSyncSession(true)
    if (response) return response
    const id = parseSchemePackageId((await params).id)
    if (id === null) return NextResponse.json({ error: '方案包不存在' }, { status: 404, headers: NO_STORE_HEADERS })

    const record = await prisma.schemePackage.findUnique({ where: { id } })
    if (!record || record.userId !== session.id || record.status !== 'READY') {
      return NextResponse.json({ error: '方案包不存在' }, { status: 404, headers: NO_STORE_HEADERS })
    }
    const filename = record.name.endsWith('.zip') ? record.name : `${record.name}.zip`
    const url = await presignGet(record.storageKey, filename)
    return NextResponse.redirect(url, { status: 302, headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    return schemeSyncError(error, 502)
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { session, response } = await schemeSyncSession(true)
    if (response) return response
    const id = parseSchemePackageId((await params).id)
    if (id === null) return NextResponse.json({ error: '方案包不存在' }, { status: 404, headers: NO_STORE_HEADERS })

    const outcome = await prisma.$transaction(async tx => {
      await lockSchemePackages(tx, session.id)
      const record = await tx.schemePackage.findUnique({ where: { id } })
      if (!record || record.userId !== session.id) {
        return {
          response: NextResponse.json({ error: '方案包不存在' }, { status: 404, headers: NO_STORE_HEADERS }),
          shouldSweep: false,
        }
      }
      await enqueueStorageDeletions(tx, [{
        storageKey: record.storageKey,
        deleteAfter: uploadWindowEnd(record.createAt),
      }])
      await tx.schemePackage.delete({ where: { id } })
      return {
        response: NextResponse.json({ success: true }, { headers: NO_STORE_HEADERS }),
        shouldSweep: true,
      }
    }, { timeout: 15_000 })

    if (outcome.shouldSweep) {
      await sweepDueStorageDeletions().catch(() => undefined)
    }

    return outcome.response
  } catch (error) {
    return schemeSyncError(error, 502)
  }
}
