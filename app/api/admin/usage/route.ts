import { NextResponse } from 'next/server'
import { checkAdminPermission } from '@/lib/adminAuth'
import {
  InvalidUsageRangeError,
  getAdminUsageStats,
  isValidMonthKey,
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

  if (rawDays !== null && rawMonth !== null) {
    return NextResponse.json(
      { error: '不能同时指定天数和月份' },
      { status: 400, headers: NO_STORE_HEADERS },
    )
  }

  let statsInput: { days?: UsageRangeDays; month?: string }
  if (rawMonth !== null) {
    if (!isValidMonthKey(rawMonth)) {
      return NextResponse.json(
        { error: '无效的月份格式，请使用 YYYY-MM' },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }
    statsInput = { month: rawMonth }
  } else if (rawDays !== null) {
    const parsed = Number(rawDays)
    if (!Number.isInteger(parsed) || !ALLOWED_DAYS.has(parsed as UsageRangeDays)) {
      return NextResponse.json(
        { error: '无效的时间范围，仅支持 7、30 或 90 天' },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }
    statsInput = { days: parsed as UsageRangeDays }
  } else {
    statsInput = { days: 7 }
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
