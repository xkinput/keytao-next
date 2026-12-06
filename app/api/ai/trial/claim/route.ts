import { claimFreeTrial, getUserAiEntitlement } from '@/lib/services/aiEntitlement'
import { billingJson, billingResponse, billingUser } from '@/lib/services/billingHttp'

export async function POST(request: Request) {
  return billingResponse(async () => {
    const userId = await billingUser(request)
    if (!await claimFreeTrial(userId)) return billingJson({ error: '试用已领取或当前无需试用', code: 'TRIAL_UNAVAILABLE' }, 409)
    return billingJson(await getUserAiEntitlement(userId))
  })
}
