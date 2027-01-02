import { NextResponse } from 'next/server'
import type { AppPlatformId } from '@/lib/appReleases'
import { checkAdminPermission } from '@/lib/adminAuth'
import {
  InvalidUsageRangeError,
  getAdminUsageStats,
  isValidMonthKey,
  isValidUsagePlatform,
  type UsageRangeDays,
} from '@/lib/services/usageStats'

const ALLOWED_DAYS = new Set<UsageRangeDays>([7, 30, 90])
const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' }

export async function GET(request: Request) {
  const authCheck = await checkAdminPermission()
  if (!authCheck.authorized) {
    return authCheck.response ?? NextResponse.json(
      { error: '权限不足' },
      { status: 403, headers: NO_STORE_HEADERS },
    )
  }

  const url = new URL(request.url)
  const rawDays = url.searchParams.get('days')
  const rawMonth = url.searchParams.get('month')
  const rawPlatform = url.searchParams.get('platform')

  if (rawDays !== null && rawMonth !== null) {
    return NextResponse.json(
      { error: '不能同时指定天数和月份' },
      { status: 400, headers: NO_STORE_HEADERS },
    )
  }

  let platform: AppPlatformId | undefined
  if (rawPlatform !== null) {
    if (!isValidUsagePlatform(rawPlatform)) {
      return NextResponse.json(
        { error: '无效的系统参数，仅支持 macos、windows、linux、android 或 ios' },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }
    platform = rawPlatform
  }

  let statsInput: { days?: UsageRangeDays; month?: string; platform?: AppPlatformId }
  if (rawMonth !== null) {
    if (!isValidMonthKey(rawMonth)) {
      return NextResponse.json(
        { error: '无效的月份格式，请使用 YYYY-MM' },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }
    statsInput = { month: rawMonth, ...(platform ? { platform } : {}) }
  } else if (rawDays !== null) {
    const parsed = Number(rawDays)
    if (!Number.isInteger(parsed) || !ALLOWED_DAYS.has(parsed as UsageRangeDays)) {
      return NextResponse.json(
        { error: '无效的时间范围，仅支持 7、30 或 90 天' },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }
    statsInput = { days: parsed as UsageRangeDays, ...(platform ? { platform } : {}) }
  } else {
    statsInput = { days: 7, ...(platform ? { platform } : {}) }
  }

  try {
    const stats = await getAdminUsageStats(statsInput)
    return NextResponse.json(stats, { headers: NO_STORE_HEADERS })
  } catch (error) {
    if (error instanceof InvalidUsageRangeError) {
      return NextResponse.json(
        { error: error.message },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }
    console.error('Get admin usage stats error:', error)
    return NextResponse.json(
      { error: '获取使用统计失败' },
      { status: 500, headers: NO_STORE_HEADERS },
    )
  }
}
