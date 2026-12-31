import { publicCloudLimitsForTier, type PublicCloudLimits } from '@/lib/cloudLimitsData'

export interface AiPlan {
  slug: string
  tier: 'lite' | 'pro' | 'max'
  name: string
  billingCycle: 'monthly' | 'yearly'
  priceFen: number
  dailyPredictLimit: number
  monthlyPredictLimit: number
  dailyTransformLimit: number
  monthlyTransformLimit: number
  cloudLimits?: PublicCloudLimits
}

export interface BillingChannels {
  xorpayWechat: boolean
  xorpayAlipay: boolean
  lantuWechat: boolean
  lantuAlipay: boolean
  afdian: boolean
  manualQr: {
    enabled: boolean
    wechatQrUrl?: string
    alipayQrUrl?: string
    instructions?: string
  }
  redeemCode: boolean
}

export interface AiEntitlement {
  isUnlimited: boolean
  tier: string
  planName: string | null
  status: string
  expiresAt: string | null
  daysRemaining: number
  canClaimTrial: boolean
  hasUsedTrial?: boolean
  trialClaimedAt?: string | null
  trialExpired?: boolean
  trialDays: number
  trialPredictTotal: number
  trialTransformTotal: number
  usage: {
    limits: { dailyPredict: number; dailyTransform: number; monthlyPredict: number; monthlyTransform: number }
    remaining: { dailyPredict: number; dailyTransform: number; monthlyPredict: number; monthlyTransform: number }
    bonus: {
      predict: number
      transform: number
      predictUsed?: number
      transformUsed?: number
      predictTotal?: number
      transformTotal?: number
    }
    resetAt: string
  }
  plans: AiPlan[]
  channels: BillingChannels
}

export interface UserOrder {
  orderNo: string
  purpose?: string
  plan?: { slug: string; name: string } | null
  channel: string
  amountFen: number
  status: string
  qrCodeUrl?: string | null
  checkoutUrl?: string | null
  wechatQrUrl?: string | null
  alipayQrUrl?: string | null
  instructions?: string | null
  memo?: string | null
  payerNote?: string | null
  sponsorMessage?: string | null
  xorpayAoid?: string | null
  xorpayStatus?: string | null
  paidAt?: string | null
  createdAt: string
}

export const DEFAULT_PLANS: AiPlan[] = [
  { slug: 'lite_monthly', tier: 'lite', name: 'Lite', billingCycle: 'monthly', priceFen: 600, dailyPredictLimit: 300, monthlyPredictLimit: 6000, dailyTransformLimit: 35, monthlyTransformLimit: 500, cloudLimits: publicCloudLimitsForTier('lite') },
  { slug: 'lite_yearly', tier: 'lite', name: 'Lite', billingCycle: 'yearly', priceFen: 4900, dailyPredictLimit: 300, monthlyPredictLimit: 6000, dailyTransformLimit: 35, monthlyTransformLimit: 500, cloudLimits: publicCloudLimitsForTier('lite') },
  { slug: 'pro_monthly', tier: 'pro', name: 'Pro', billingCycle: 'monthly', priceFen: 1200, dailyPredictLimit: 1200, monthlyPredictLimit: 25000, dailyTransformLimit: 130, monthlyTransformLimit: 2000, cloudLimits: publicCloudLimitsForTier('pro') },
  { slug: 'pro_yearly', tier: 'pro', name: 'Pro', billingCycle: 'yearly', priceFen: 9900, dailyPredictLimit: 1200, monthlyPredictLimit: 25000, dailyTransformLimit: 130, monthlyTransformLimit: 2000, cloudLimits: publicCloudLimitsForTier('pro') },
  { slug: 'max_monthly', tier: 'max', name: 'Max', billingCycle: 'monthly', priceFen: 2500, dailyPredictLimit: 3500, monthlyPredictLimit: 80000, dailyTransformLimit: 400, monthlyTransformLimit: 6500, cloudLimits: publicCloudLimitsForTier('max') },
  { slug: 'max_yearly', tier: 'max', name: 'Max', billingCycle: 'yearly', priceFen: 19900, dailyPredictLimit: 3500, monthlyPredictLimit: 80000, dailyTransformLimit: 400, monthlyTransformLimit: 6500, cloudLimits: publicCloudLimitsForTier('max') },
]

export const TIER_TITLES: Record<string, string> = {
  lite: '轻享版 Lite',
  pro: '专业版 Pro',
  max: '旗舰版 Max',
}

export const TIER_TAGLINES: Record<string, string> = {
  lite: '日常聊天与基础纠错够用',
  pro: '高频办公、润色与跨语种沟通首选',
  max: '重度写作与全天候多语言输入无忧',
}

export const CHANNEL_LABELS: Record<string, string> = {
  XORPAY_WECHAT: '微信扫码 (XorPay)',
  XORPAY_ALIPAY: '支付宝扫码 (XorPay)',
  MANUAL_QR: '人工收款码',
  REDEEM_CODE: '卡密兑换',
  LANTU_WECHAT: '微信支付',
  LANTU_ALIPAY: '支付宝',
  AFDIAN: '爱发电',
  APPLE_IAP: 'Apple IAP',
  GOOGLE_PLAY: 'Google Play',
  ADMIN_GRANT: '后台发放',
  TRIAL: '免费体验',
}

export const ORDER_STATUS_META: Record<string, { label: string; color: 'success' | 'warning' | 'danger' | 'default' }> = {
  PENDING: { label: '等待付款', color: 'warning' },
  PAID: { label: '已收款', color: 'success' },
  CANCELED: { label: '已取消', color: 'default' },
  FAILED: { label: '失败', color: 'danger' },
  REFUNDED: { label: '已退款', color: 'danger' },
}

export const XORPAY_STATUS_META: Record<string, { label: string; color: 'success' | 'warning' | 'danger' | 'default' }> = {
  success: { label: 'XorPay 已回调收款', color: 'success' },
  payed: { label: 'XorPay 已收款', color: 'success' },
  new: { label: '等待扫码付款', color: 'warning' },
  expire: { label: '二维码已过期', color: 'default' },
  fee_error: { label: '通道余额不足', color: 'danger' },
}

export function formatPrice(fen: number) {
  return (fen / 100).toFixed(fen % 100 === 0 ? 0 : 2)
}

export function formatDate(value: string | null | undefined) {
  if (!value) return '—'
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}
