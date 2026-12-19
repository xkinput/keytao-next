const env = process.env

const isDisabled = (value: string | undefined) =>
  ['0', 'false'].includes((value ?? '').trim().toLowerCase())

export function billingChannels() {
  const lantu = Boolean(env.LANTU_MCH_ID && env.LANTU_API_KEY && env.LANTU_NOTIFY_URL)
  const xorpay = Boolean(env.XORPAY_AID?.trim() && env.XORPAY_APP_SECRET?.trim())
  const wechatQrUrl = env.MANUAL_PAY_WECHAT_QR_URL
  const alipayQrUrl = env.MANUAL_PAY_ALIPAY_QR_URL
  const storeAccounts = Boolean(env.BILLING_ACCOUNT_TOKEN_KEY)
  return {
    lantuWechat: lantu,
    lantuAlipay: lantu && !isDisabled(env.LANTU_ALIPAY_ENABLED),
    xorpayWechat: xorpay && !isDisabled(env.XORPAY_WECHAT_ENABLED),
    xorpayAlipay: xorpay && !isDisabled(env.XORPAY_ALIPAY_ENABLED),
    afdian: Boolean(env.AFDIAN_USER_ID && env.AFDIAN_TOKEN && env.AFDIAN_PLAN_MAPPING),
    manualQr: {
      enabled: Boolean(wechatQrUrl || alipayQrUrl),
      wechatQrUrl,
      alipayQrUrl,
      instructions: env.MANUAL_PAY_INSTRUCTIONS || '请在付款时填写订单附言，付款后提交付款备注。',
    },
    redeemCode: true,
    appleIap: Boolean(
      storeAccounts && env.APPLE_IAP_BUNDLE_ID && env.APPLE_IAP_ROOT_CERTS
      && (env.APPLE_IAP_ENVIRONMENT === 'sandbox' || Number(env.APPLE_IAP_APP_ID) > 0),
    ),
    googlePlay: Boolean(storeAccounts && env.GOOGLE_PLAY_PACKAGE_NAME && env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON),
  }
}
