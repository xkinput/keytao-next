import { buildClientCompatibilityInfo } from '@/lib/services/aiCompatibility'
import { getUserAiEntitlement } from '@/lib/services/aiEntitlement'
import { billingJson, billingResponse, billingUser } from '@/lib/services/billingHttp'
import { storeAccountTokens } from '@/lib/services/storeBilling'

export async function GET(request: Request) {
  return billingResponse(async () => {
    const userId = await billingUser(request)
    return billingJson({
      ...await getUserAiEntitlement(userId),
      storeAccountTokens: storeAccountTokens(userId),
      clientCompatibility: buildClientCompatibilityInfo(request),
    })
  })
}
