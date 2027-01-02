import { NextResponse } from 'next/server'
import { checkAdminPermission } from '@/lib/adminAuth'
import { getAdminUsageStats, type UsageRangeDays } from '@/lib/services/usageStats'

const ALLOWED_DAYS = new Set<UsageRangeDays>([7, 30, 90])

export async function GET(request: Request) {
  const authCheck = await checkAdminPermission()
  if (!authCheck.authorized) {
    return authCheck.response ?? NextResponse.json(
      { error: '权限不足' },
      { status: 403, headers: { 'Cache-Control': 'private, no-store' } },
    )
  }

  const url = new URL(request.url)
  const rawDays = url.searchParams.get('days')
  let days: UsageRangeDays = 7
  if (rawDays !== null) {
    const parsed = Number(rawDays)
    if (!Number.isInteger(parsed) || !ALLOWED_DAYS.has(parsed as UsageRangeDays)) {
      return NextResponse.json(
        { error: '无效的时间范围，仅支持 7、30 或 90 天' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
      )
    }
    days = parsed as UsageRangeDays
  }

  try {
    const stats = await getAdminUsageStats({ days })
    return NextResponse.json(stats, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch (error) {
    console.error('Get admin usage stats error:', error)
    return NextResponse.json(
      { error: '获取使用统计失败' },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } },
    )
  }
}
