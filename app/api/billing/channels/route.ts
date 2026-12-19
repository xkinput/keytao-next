import { billingChannels } from '@/lib/services/billingChannels'
import { billingJson } from '@/lib/services/billingHttp'

export function GET() {
  return billingJson({ channels: billingChannels() })
}
