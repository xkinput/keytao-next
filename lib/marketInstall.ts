import type { MarketItemKind } from '@prisma/client'
import type { MarketSort } from '@/lib/services/market'

export type MarketKind = MarketItemKind

export const MARKET_SCHEME_COPYRIGHT = '方案版权归原作者所有，如有侵权请举报。'

export const MARKET_INSTALL_FALLBACK_DELAY_MS = 1500

export const MARKET_RATE_LIMITED_DIGEST = 'MARKET_RATE_LIMITED'
export const MARKET_RATE_LIMITED_MESSAGE = '操作过于频繁，请稍后再试'
export const MARKET_UNAVAILABLE_MESSAGE = '市场服务暂时不可用，请稍后重试'
export const MARKET_QUERY_PRE_SLICE_CHARS = 256
export const MARKET_CURSOR_MAX_LENGTH = 512

export function getMarketErrorMessageByDigest(digest?: string | null): string {
  return digest === MARKET_RATE_LIMITED_DIGEST
    ? MARKET_RATE_LIMITED_MESSAGE
    : MARKET_UNAVAILABLE_MESSAGE
}

export const MARKET_KIND_LABELS: Readonly<Record<MarketKind, string>> = {
  theme: '主题',
  scheme: '方案',
  keyboard: '键盘',
}

export const MARKET_SORT_LABELS: Readonly<Record<MarketSort, string>> = {
  downloads: '下载最多',
  newest: '最新',
  likes: '喜欢最多',
}

export function buildMarketInstallUrl(itemId: string): string {
  return `keytao://ime/market?item=${encodeURIComponent(itemId)}`
}

export function buildMarketIntentUrl(itemId: string, origin: string): string {
  const encodedId = encodeURIComponent(itemId)
  const cleanOrigin = origin.replace(/\/+$/, '')
  const fallbackUrl = `${cleanOrigin}/market/${encodedId}?install=1`
  return `intent://ime/market?item=${encodedId}#Intent;scheme=keytao;S.browser_fallback_url=${encodeURIComponent(fallbackUrl)};end`
}

export function isBlockedInAppBrowser(userAgent: string): boolean {
  return (
    userAgent.includes('MicroMessenger') ||
    userAgent.includes(' QQ/') ||
    /;\s*wv\)/i.test(userAgent)
  )
}

export type InstallClickDecision = 'in_app_blocked' | 'launch_app'

export function decideInstallClick(userAgent: string): InstallClickDecision {
  return isBlockedInAppBrowser(userAgent) ? 'in_app_blocked' : 'launch_app'
}

export function shouldUseTopLevelSchemeLaunch(userAgent: string): boolean {
  return /iPhone|iPad|iPod|Android/i.test(userAgent)
}

const ANDROID_NON_CHROME_BROWSER_TOKEN =
  /\b(?:MQQBrowser|UCBrowser|Quark|MiuiBrowser|HeyTapBrowser|VivoBrowser|HuaweiBrowser|HonorBrowser|OplusBrowser|baidubrowser|baiduboxapp|BIDUBrowser|SogouMobileBrowser|XiaoMi|HMSCore|OPR|OPT|YaBrowser)\b/i

function isAndroidIntentBrowser(userAgent: string): boolean {
  const ua = userAgent.trim()
  if (!/\bAndroid\b/i.test(ua)) return false
  if (/\bFirefox\/[\d.]+/i.test(ua) && !/\bSeamonkey\//i.test(ua)) return true
  if (/\bSamsungBrowser\/[\d.]+/i.test(ua)) return true
  if (/\bEdgA\/[\d.]+/i.test(ua)) return true
  if (ANDROID_NON_CHROME_BROWSER_TOKEN.test(ua)) return false
  if (/\bVersion\/\d+/i.test(ua)) return false
  return /\(KHTML, like Gecko\) Chrome\/[\d.]+ (?:Mobile )?Safari\/[\d.]+$/.test(ua)
}

export type MarketInstallAction =
  | { kind: 'in_app_blocked' }
  | { kind: 'intent'; url: string }
  | { kind: 'top_level'; url: string }
  | { kind: 'iframe'; url: string }

export function resolveMarketInstallAction(
  userAgent: string,
  itemId: string,
  origin: string,
): MarketInstallAction {
  if (isBlockedInAppBrowser(userAgent)) {
    return { kind: 'in_app_blocked' }
  }
  if (isAndroidIntentBrowser(userAgent)) {
    return { kind: 'intent', url: buildMarketIntentUrl(itemId, origin) }
  }
  const schemeUrl = buildMarketInstallUrl(itemId)
  if (shouldUseTopLevelSchemeLaunch(userAgent)) {
    return { kind: 'top_level', url: schemeUrl }
  }
  return { kind: 'iframe', url: schemeUrl }
}

export function consumeInstallFallbackParam(href: string): string | null {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return null
  }
  if (url.searchParams.get('install') !== '1') {
    return null
  }
  url.searchParams.delete('install')
  return `${url.pathname}${url.search}${url.hash}`
}

export interface InstallFallbackCheckState {
  hidden: boolean
  blurred: boolean
  pageHiddenDuringWait: boolean
  blurredDuringWait: boolean
}

export function shouldShowInstallFallback(state: InstallFallbackCheckState): boolean {
  return (
    !state.hidden &&
    !state.blurred &&
    !state.pageHiddenDuringWait &&
    !state.blurredDuringWait
  )
}

export function getInstallFallbackCopy(kind: MarketKind): string {
  return `先安装输入法，再回来安装这个${MARKET_KIND_LABELS[kind]}。`
}

export function sanitizeMarketSourceUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || /\s/.test(trimmed) || !trimmed.toLowerCase().startsWith('https://')) {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) {
    return null
  }
  return parsed.toString()
}

function withThousandsSeparator(value: number): string {
  const digits = String(value)
  if (digits.length <= 3) return digits
  let out = ''
  const lead = digits.length % 3
  if (lead > 0) out += digits.slice(0, lead)
  for (let i = lead; i < digits.length; i += 3) {
    if (out.length > 0) out += ','
    out += digits.slice(i, i + 3)
  }
  return out
}

/**
 * Matches the App's `formatMarketCount`: `1,286`, and from `10,000` on `1.2 万`
 * (one decimal place, no trailing `.0`).
 */
export function formatMarketCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '0'
  const whole = Math.floor(count)
  if (whole < 1000) return String(whole)
  if (whole < 10_000) return withThousandsSeparator(whole)
  const tenths = Math.floor(whole / 1000)
  const wan = Math.floor(tenths / 10)
  const frac = tenths % 10
  const head = withThousandsSeparator(wan)
  return frac === 0 ? `${head} 万` : `${head}.${frac} 万`
}

export function formatMarketBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const kb = 1024
  const mb = 1024 * 1024
  if (bytes < kb) return `${Math.floor(bytes)} B`
  if (bytes < mb) {
    if (bytes % kb === 0) return `${bytes / kb} KB`
    const text = (bytes / kb).toFixed(1)
    return text.endsWith('.0') ? `${text.slice(0, -2)} KB` : `${text} KB`
  }
  if (bytes % mb === 0) return `${bytes / mb} MB`
  const text = (bytes / mb).toFixed(1)
  return text.endsWith('.0') ? `${text.slice(0, -2)} MB` : `${text} MB`
}

export function formatSchemeVersion(raw?: string | null): string | null {
  const trimmed = raw?.trim() ?? ''
  if (!trimmed) return null
  if (trimmed.startsWith('v') || trimmed.startsWith('V')) {
    const rest = trimmed.slice(1).trim()
    return rest ? `v${rest}` : null
  }
  return `v${trimmed}`
}

export function formatSchemeEntryTag(entryCount: number): string {
  if (!Number.isFinite(entryCount) || entryCount <= 0) return ''
  const n = Math.floor(entryCount)
  return n >= 10_000 ? `${formatMarketCount(n)}词` : `${formatMarketCount(n)} 词`
}

export function formatMarketDate(publishedAt: string): string {
  const trimmed = publishedAt.trim()
  return trimmed.length >= 10 ? trimmed.slice(0, 10) : trimmed
}

export function firstDisplayChar(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return '方'
  return Array.from(trimmed)[0] ?? '方'
}

function firstParam(raw: string | string[] | null | undefined): string | null {
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw) && typeof raw[0] === 'string') return raw[0]
  return null
}

export function parseMarketKindParam(raw: string | string[] | null | undefined): MarketKind {
  const value = firstParam(raw)
  if (value === 'theme' || value === 'scheme' || value === 'keyboard') {
    return value
  }
  return 'theme'
}

export function parseMarketSortParam(raw: string | string[] | null | undefined): MarketSort {
  const value = firstParam(raw)
  if (value === 'downloads' || value === 'newest' || value === 'likes') {
    return value
  }
  return 'downloads'
}

export function parseMarketQueryParam(raw: string | string[] | null | undefined): string {
  const value = firstParam(raw)
  if (!value) return ''
  return Array.from(value.trim().slice(0, MARKET_QUERY_PRE_SLICE_CHARS))
    .slice(0, 64)
    .join('')
}

export function buildMarketListHref(params: {
  kind: MarketKind
  sort: MarketSort
  q: string
}): string {
  const sp = new URLSearchParams()
  if (params.kind !== 'theme') sp.set('kind', params.kind)
  if (params.sort !== 'downloads') sp.set('sort', params.sort)
  const trimmedQ = params.q.trim()
  if (trimmedQ) sp.set('q', trimmedQ)
  const qs = sp.toString()
  return qs ? `/market?${qs}` : '/market'
}
