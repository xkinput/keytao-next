import { NextRequest, NextResponse } from 'next/server'
import { createAltchaChallenge } from '@/lib/altcha'
import { checkRateLimit } from '@/lib/rateLimit'
import { extractClientIp } from '@/lib/services/aiPredictGuard'
import { consumeRateLimit } from '@/lib/sharedRateLimit'
import { summarizeServerError } from '@/lib/serverErrorLog'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const ip = extractClientIp(request) || 'unknown'
    const burst = checkRateLimit(`captcha:challenge:${ip}`)
    const ipLimit = await consumeRateLimit(`captcha:challenge:ip:${ip}`, {
      limit: 60,
      windowMs: 10 * 60 * 1000,
    }).catch(() => null)

    if (!burst.allowed || (ipLimit && !ipLimit.allowed)) {
      const retryAfterMs = Math.max(burst.retryAfterMs, ipLimit?.retryAfterMs ?? 0)
      return NextResponse.json(
        { error: '请求过于频繁，请稍后再试' },
        {
          status: 429,
          headers: {
            'Retry-After': String(Math.max(1, Math.ceil(retryAfterMs / 1000))),
            'Cache-Control': 'no-store',
          },
        },
      )
    }

    const challenge = await createAltchaChallenge()
    return NextResponse.json(challenge, {
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    console.error('ALTCHA challenge error:', {
      route: '/api/captcha/challenge',
      error: summarizeServerError(error),
    })
    return NextResponse.json(
      { error: '安全验证初始化失败，请稍后重试' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}
