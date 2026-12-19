import { claimFreeTrial, getUserAiEntitlement } from '@/lib/services/aiEntitlement'
import { extractClientIp, hashIp } from '@/lib/services/aiPredictGuard'
import { billingJson, billingResponse, billingUser } from '@/lib/services/billingHttp'
import { BillingError } from '@/lib/services/billingProviders'
import { consumeRateLimit } from '@/lib/sharedRateLimit'
import { verifyTurnstileToken } from '@/lib/turnstile'

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

function trialIpWeeklyLimit() {
  const parsed = Number(process.env.AI_TRIAL_IP_WEEKLY_LIMIT?.trim() ?? '')
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 50 ? parsed : 2
}

export async function POST(request: Request) {
  return billingResponse(async () => {
    const userId = await billingUser(request)
    const userLimit = await consumeRateLimit(`ai:trial:user:${userId}`, { limit: 5, windowMs: 60_000 })
    if (!userLimit.allowed) throw new BillingError('请求过于频繁，请稍后再试', 429)

    const ip = extractClientIp(request)
    if (process.env.TURNSTILE_SECRET_KEY?.trim()) {
      const token = request.headers.get('x-turnstile-token')
      const verified = await verifyTurnstileToken(token, ip || undefined)
      if (!verified.ok) throw new BillingError(verified.error ?? '安全验证失败', 403)
    }

    if (ip) {
      const ipLimit = await consumeRateLimit(`ai:trial:ip:${hashIp(ip)}`, {
        limit: trialIpWeeklyLimit(),
        windowMs: WEEK_MS,
      })
      if (!ipLimit.allowed) {
        throw new BillingError('当前网络本周免费试用领取次数已达上限，请直接订阅或稍后再试', 429)
      }
    }

    if (!await claimFreeTrial(userId)) {
      return billingJson({ error: '试用已领取或当前无需试用', code: 'TRIAL_UNAVAILABLE' }, 409)
    }
    return billingJson(await getUserAiEntitlement(userId))
  })
}
