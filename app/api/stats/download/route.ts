import { NextResponse } from 'next/server'
import {
  InvalidJsonBodyError,
  readLimitedJson,
  RequestBodyTooLargeError,
} from '@/lib/limitedJsonBody'
import {
  recordCdnDownload,
  verifyStatsIngestSecret,
  type DownloadClientKind,
} from '@/lib/services/usageStats'

const MAX_DOWNLOAD_BODY_BYTES = 1024
const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const

export async function POST(request: Request) {
  const expectedSecret = process.env.STATS_INGEST_SECRET?.trim()
  if (!expectedSecret) {
    return NextResponse.json(
      { error: '统计接收未配置' },
      { status: 503, headers: NO_STORE_HEADERS },
    )
  }

  const providedSecret = request.headers.get('x-stats-ingest-secret')
  if (!verifyStatsIngestSecret(providedSecret, expectedSecret)) {
    return NextResponse.json(
      { error: '未授权' },
      { status: 401, headers: NO_STORE_HEADERS },
    )
  }

  let body: unknown
  try {
    body = await readLimitedJson(request, MAX_DOWNLOAD_BODY_BYTES)
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: '请求体过大' }, { status: 413, headers: NO_STORE_HEADERS })
    }
    if (error instanceof InvalidJsonBodyError) {
      return NextResponse.json({ error: '请求格式错误' }, { status: 400, headers: NO_STORE_HEADERS })
    }
    return NextResponse.json({ error: '请求读取失败' }, { status: 400, headers: NO_STORE_HEADERS })
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: '请求参数无效' }, { status: 400, headers: NO_STORE_HEADERS })
  }

  const { key, client } = body as { key?: unknown; client?: unknown }
  if (typeof key !== 'string' || (client !== 'app' && client !== 'web')) {
    return NextResponse.json({ error: '请求参数无效' }, { status: 400, headers: NO_STORE_HEADERS })
  }

  try {
    const recorded = await recordCdnDownload({
      key,
      client: client as DownloadClientKind,
    })
    if (!recorded) {
      return NextResponse.json({ error: '无效的安装包路径' }, { status: 400, headers: NO_STORE_HEADERS })
    }
    return new NextResponse(null, { status: 204, headers: NO_STORE_HEADERS })
  } catch {
    return NextResponse.json({ error: '记录下载失败' }, { status: 500, headers: NO_STORE_HEADERS })
  }
}
