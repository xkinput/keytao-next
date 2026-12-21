import { NextRequest, NextResponse } from 'next/server'
import { verifyBotToken } from '@/lib/botAuth'
import { listMiaomiaoAutoReviewQueue } from '@/lib/services/batchBotReviewService'
import {
  clearDbOutage,
  getDbOutageRetryAfterSeconds,
  getEmptyPollRetrySeconds,
  isDatabaseUnavailableError,
  recordDbOutage,
  recordEmptyPoll,
} from '@/lib/services/botPollGuard'

const AUTO_REVIEW_EMPTY_CACHE_KEY = 'auto-review-queue'
const IDLE_POLL_HINT_SECONDS = 1800

export async function GET(request: NextRequest) {
  try {
    if (!await verifyBotToken()) {
      return NextResponse.json({ success: false, message: '未授权' }, { status: 401 })
    }
    const limit = Number(request.nextUrl.searchParams.get('limit') ?? 12)
    if (!Number.isInteger(limit) || limit < 1 || limit > 12) {
      return NextResponse.json({ success: false, message: '每组复审须包含 1 至 12 个词条' }, { status: 400 })
    }

    const outageRetry = getDbOutageRetryAfterSeconds()
    if (outageRetry !== null) {
      return NextResponse.json(
        { success: false, message: '数据库服务暂不可用，请稍后再试' },
        {
          status: 503,
          headers: {
            'Retry-After': String(outageRetry),
            'X-Auto-Review-Cache': 'circuit-open',
          },
        },
      )
    }

    const cachedEmptySeconds = getEmptyPollRetrySeconds(AUTO_REVIEW_EMPTY_CACHE_KEY)
    if (cachedEmptySeconds !== null) {
      return NextResponse.json(
        { success: true, batchId: null, items: [] },
        {
          headers: {
            'Cache-Control': 'private, no-store',
            'X-Auto-Review-Cache': 'hit',
            'X-Next-Poll-Seconds': String(Math.max(cachedEmptySeconds, IDLE_POLL_HINT_SECONDS)),
          },
        },
      )
    }

    const result = await listMiaomiaoAutoReviewQueue(limit)
    clearDbOutage()
    const isEmpty = result.batchId === null || result.items.length === 0
    if (isEmpty) {
      recordEmptyPoll(AUTO_REVIEW_EMPTY_CACHE_KEY)
    }
    return NextResponse.json(
      { success: true, ...result },
      {
        headers: {
          'Cache-Control': 'private, no-store',
          ...(isEmpty ? { 'X-Next-Poll-Seconds': String(IDLE_POLL_HINT_SECONDS) } : {}),
        },
      },
    )
  } catch (error) {
    console.error('Automatic Miaomiao review queue error:', error)
    if (isDatabaseUnavailableError(error)) {
      const retryAfter = recordDbOutage()
      return NextResponse.json(
        { success: false, message: '数据库服务暂不可用，请稍后再试' },
        { status: 503, headers: { 'Retry-After': String(retryAfter) } },
      )
    }
    return NextResponse.json({ success: false, message: '无法获取待复审词条' }, { status: 500 })
  }
}
