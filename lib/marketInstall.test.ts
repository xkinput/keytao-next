import { describe, expect, it, vi } from 'vitest'
import {
  buildMarketInstallUrl,
  buildMarketListHref,
  consumeInstallFallbackParam,
  decideInstallClick,
  formatMarketCount,
  formatSchemeEntryTag,
  formatSchemeVersion,
  getInstallFallbackCopy,
  isBlockedInAppBrowser,
  parseMarketQueryParam,
  resolveMarketInstallAction,
  sanitizeMarketSourceUrl,
  shouldShowInstallFallback,
  shouldUseTopLevelSchemeLaunch,
} from './marketInstall'

describe('market install button decisions', () => {
  it('builds the keytao deep link with encoded item id', () => {
    expect(buildMarketInstallUrl('abc_123-XYZ')).toBe('keytao://ime/market?item=abc_123-XYZ')
    expect(buildMarketInstallUrl('a&b=c')).toBe('keytao://ime/market?item=a%26b%3Dc')
  })

  it('detects WeChat and QQ in-app browsers and blocks deep links for them', () => {
    const wechatUa =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.49'
    const qqUa =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36 V1_AND_SQ_9.0.1_0_YYB_D QQ/9.0.1.1234'
    const normalSafariUa =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15'
    const qqBrowserDesktopUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36'

    expect(isBlockedInAppBrowser(wechatUa)).toBe(true)
    expect(isBlockedInAppBrowser(qqUa)).toBe(true)
    expect(isBlockedInAppBrowser(normalSafariUa)).toBe(false)
    expect(isBlockedInAppBrowser(qqBrowserDesktopUa)).toBe(false)

    expect(decideInstallClick(wechatUa)).toBe('in_app_blocked')
    expect(decideInstallClick(qqUa)).toBe('in_app_blocked')
    expect(decideInstallClick(normalSafariUa)).toBe('launch_app')

    expect(shouldUseTopLevelSchemeLaunch(normalSafariUa)).toBe(false)
    expect(shouldUseTopLevelSchemeLaunch(qqBrowserDesktopUa)).toBe(false)
    expect(shouldUseTopLevelSchemeLaunch('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)')).toBe(true)
    expect(shouldUseTopLevelSchemeLaunch('Mozilla/5.0 (Linux; Android 14; Pixel 8)')).toBe(true)
  })

  it('shows the fallback sheet only when the page stayed visible and focused throughout the wait', () => {
    expect(
      shouldShowInstallFallback({
        hidden: false,
        blurred: false,
        pageHiddenDuringWait: false,
        blurredDuringWait: false,
      }),
    ).toBe(true)

    expect(
      shouldShowInstallFallback({
        hidden: true,
        blurred: false,
        pageHiddenDuringWait: false,
        blurredDuringWait: false,
      }),
    ).toBe(false)

    expect(
      shouldShowInstallFallback({
        hidden: false,
        blurred: true,
        pageHiddenDuringWait: false,
        blurredDuringWait: false,
      }),
    ).toBe(false)

    expect(
      shouldShowInstallFallback({
        hidden: false,
        blurred: false,
        pageHiddenDuringWait: true,
        blurredDuringWait: false,
      }),
    ).toBe(false)

    expect(
      shouldShowInstallFallback({
        hidden: false,
        blurred: false,
        pageHiddenDuringWait: false,
        blurredDuringWait: true,
      }),
    ).toBe(false)
  })

  it('returns the exact fallback sentence for theme, scheme, and keyboard', () => {
    expect(getInstallFallbackCopy('theme')).toBe('先安装输入法，再回来安装这个主题。')
    expect(getInstallFallbackCopy('scheme')).toBe('先安装输入法，再回来安装这个方案。')
    expect(getInstallFallbackCopy('keyboard')).toBe('先安装输入法，再回来安装这个键盘。')
  })
})

describe('market source URL sanitization and formatting helpers', () => {
  it('allows only clean https URLs without credentials for scheme sources', () => {
    expect(sanitizeMarketSourceUrl('https://github.com/linjiansong/wubi86-plus')).toBe(
      'https://github.com/linjiansong/wubi86-plus',
    )
    expect(sanitizeMarketSourceUrl('http://github.com/linjiansong/wubi86-plus')).toBeNull()
    expect(sanitizeMarketSourceUrl('javascript:alert(1)')).toBeNull()
    expect(sanitizeMarketSourceUrl('data:text/html,<script>alert(1)</script>')).toBeNull()
    expect(sanitizeMarketSourceUrl('https://user:pass@example.com/repo')).toBeNull()
    expect(sanitizeMarketSourceUrl('个人整理')).toBeNull()
  })

  it('formats counts, versions, entry tags, and canonical list URLs like the App', () => {
    expect(formatMarketCount(0)).toBe('0')
    expect(formatMarketCount(128)).toBe('128')
    expect(formatMarketCount(1286)).toBe('1,286')
    expect(formatMarketCount(124000)).toBe('12.4 万')
    expect(formatMarketCount(160000)).toBe('16 万')

    expect(formatSchemeVersion('3.2')).toBe('v3.2')
    expect(formatSchemeVersion('v1.8')).toBe('v1.8')
    expect(formatSchemeVersion('  ')).toBeNull()

    expect(formatSchemeEntryTag(124000)).toBe('12.4 万词')
    expect(formatSchemeEntryTag(5400)).toBe('5,400 词')

    expect(buildMarketListHref({ kind: 'theme', sort: 'downloads', q: '' })).toBe('/market')
    expect(buildMarketListHref({ kind: 'scheme', sort: 'likes', q: '五笔' })).toBe(
      '/market?kind=scheme&sort=likes&q=%E4%BA%94%E7%AC%94',
    )
  })

  it('pre-slices oversized q before Array.from splitting (Finding 5)', () => {
    const spy = vi.spyOn(Array, 'from')
    try {
      const huge = 'a'.repeat(5000)
      const parsed = parseMarketQueryParam(huge)
      expect(parsed).toHaveLength(64)
      expect(spy).toHaveBeenCalledTimes(1)
      const arg = spy.mock.calls[0]?.[0]
      expect(typeof arg === 'string' ? arg.length : Infinity).toBeLessThanOrEqual(256)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('resolveMarketInstallAction user-agent table (Finding 2)', () => {
  const origin = 'https://keytao.rea.ink'
  const itemId = 'thm_fireworks1'
  const expectedScheme = 'keytao://ime/market?item=thm_fireworks1'
  const expectedFallback = encodeURIComponent(`${origin}/market/${itemId}?install=1`)
  const expectedIntent = `intent://ime/market?item=${itemId}#Intent;scheme=keytao;S.browser_fallback_url=${expectedFallback};end`

  const cases: ReadonlyArray<readonly [string, string, { kind: string; url?: string }]> = [
    // Android Chrome, Edge, Samsung Internet, Firefox -> intent://
    [
      'Android Chrome phone',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.122 Mobile Safari/537.36',
      { kind: 'intent', url: expectedIntent },
    ],
    [
      'Android Chrome reduced UA',
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      { kind: 'intent', url: expectedIntent },
    ],
    [
      'Android Chrome tablet',
      'Mozilla/5.0 (Linux; Android 14; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.122 Safari/537.36',
      { kind: 'intent', url: expectedIntent },
    ],
    [
      'Android Edge',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.122 Mobile Safari/537.36 EdgA/126.0.2592.79',
      { kind: 'intent', url: expectedIntent },
    ],
    [
      'Samsung Internet',
      'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
      { kind: 'intent', url: expectedIntent },
    ],
    [
      'Android Firefox',
      'Mozilla/5.0 (Android 14; Mobile; rv:127.0) Gecko/127.0 Firefox/127.0',
      { kind: 'intent', url: expectedIntent },
    ],

    // Other Android browsers -> top-level keytao://
    [
      'Android MQQBrowser',
      'Mozilla/5.0 (Linux; U; Android 14; zh-cn; 23116PN5BC Build/UKQ1.230804.001) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/109.0.5414.86 MQQBrowser/14.9 Mobile Safari/537.36',
      { kind: 'top_level', url: expectedScheme },
    ],
    [
      'Android UCBrowser',
      'Mozilla/5.0 (Linux; U; Android 13; zh-CN; V2227A) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/100.0.4896.58 UCBrowser/16.2.0.1281 Mobile Safari/537.36',
      { kind: 'top_level', url: expectedScheme },
    ],
    [
      'Android Quark',
      'Mozilla/5.0 (Linux; U; Android 14; zh-CN; 23116PN5BC) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/100.0.4896.58 Quark/6.12.6.560 Mobile Safari/537.36',
      { kind: 'top_level', url: expectedScheme },
    ],
    [
      'Android MiuiBrowser',
      'Mozilla/5.0 (Linux; U; Android 14; zh-cn; 23116PN5BC Build/UKQ1) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/112.0.5615.136 Mobile Safari/537.36 XiaoMi/MiuiBrowser/18.2.150321',
      { kind: 'top_level', url: expectedScheme },
    ],
    [
      'Android HeyTapBrowser',
      'Mozilla/5.0 (Linux; U; Android 14; zh-cn; PJD110 Build/UKQ1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.5790.166 Mobile Safari/537.36 HeyTapBrowser/45.10.2.1',
      { kind: 'top_level', url: expectedScheme },
    ],
    [
      'Android VivoBrowser',
      'Mozilla/5.0 (Linux; U; Android 14; zh-cn; V2324A Build/UP1A) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/110.0.5481.154 Mobile Safari/537.36 VivoBrowser/17.3.10.0',
      { kind: 'top_level', url: expectedScheme },
    ],
    [
      'Android HuaweiBrowser',
      'Mozilla/5.0 (Linux; Android 12; ALN-AL00; HMSCore 6.13.0.302) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/99.0.4844.88 HuaweiBrowser/15.0.2.301 Mobile Safari/537.36',
      { kind: 'top_level', url: expectedScheme },
    ],
    [
      'Android Baidu Browser',
      'Mozilla/5.0 (Linux; Android 14; 23116PN5BC) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/109.0.5414.86 Mobile Safari/537.36 baidubrowser/6.2.1.10',
      { kind: 'top_level', url: expectedScheme },
    ],
    [
      'Android Baidu App',
      'Mozilla/5.0 (Linux; Android 14; 23116PN5BC) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/109.0.5414.86 Mobile Safari/537.36 baiduboxapp/13.55.0.10',
      { kind: 'top_level', url: expectedScheme },
    ],

    // iPhone / iPad -> top-level keytao://
    [
      'iPhone Safari',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      { kind: 'top_level', url: expectedScheme },
    ],
    [
      'iPad Safari',
      'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      { kind: 'top_level', url: expectedScheme },
    ],
    [
      'iPhone Chrome',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.108 Mobile/15E148 Safari/604.1',
      { kind: 'top_level', url: expectedScheme },
    ],

    // PC -> hidden iframe
    [
      'macOS Safari',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
      { kind: 'iframe', url: expectedScheme },
    ],
    [
      'Windows Chrome',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      { kind: 'iframe', url: expectedScheme },
    ],
    [
      'Linux Firefox',
      'Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0',
      { kind: 'iframe', url: expectedScheme },
    ],
    [
      'Windows QQBrowser desktop',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/116.0.0.0 Safari/537.36 QQBrowser/12.5.5659.400',
      { kind: 'iframe', url: expectedScheme },
    ],

    // Blocked in-app browsers & Android WebViews (; wv))
    [
      'WeChat iOS',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.49(0x18003137) NetType/WIFI Language/zh_CN',
      { kind: 'in_app_blocked' },
    ],
    [
      'WeChat Android',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240605.024; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/122.0.6261.120 Mobile Safari/537.36 MicroMessenger/8.0.49',
      { kind: 'in_app_blocked' },
    ],
    [
      'QQ in-app Android',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 V1_AND_SQ_9.0.1_0_YYB_D QQ/9.0.1.1234',
      { kind: 'in_app_blocked' },
    ],
    [
      'Generic Android WebView (; wv))',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240605.024; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.122 Mobile Safari/537.36',
      { kind: 'in_app_blocked' },
    ],
    [
      'Weibo Android WebView (; wv))',
      'Mozilla/5.0 (Linux; Android 14; 23116PN5BC Build/UKQ1.230804.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/118.0.5993.111 Mobile Safari/537.36 Weibo (Xiaomi-23116PN5BC__weibo__14.5.0)',
      { kind: 'in_app_blocked' },
    ],
  ]

  it.each(cases)('%s', (_name, ua, expected) => {
    expect(resolveMarketInstallAction(ua, itemId, origin)).toEqual(expected)
  })

  it('consumes ?install=1 cleanly while preserving other query parameters and hash', () => {
    expect(consumeInstallFallbackParam('https://keytao.rea.ink/market/thm_1?install=1')).toBe(
      '/market/thm_1',
    )
    expect(
      consumeInstallFallbackParam('https://keytao.rea.ink/market/thm_1?foo=bar&install=1#top'),
    ).toBe('/market/thm_1?foo=bar#top')
    expect(consumeInstallFallbackParam('https://keytao.rea.ink/market/thm_1?install=0')).toBeNull()
    expect(consumeInstallFallbackParam('https://keytao.rea.ink/market/thm_1')).toBeNull()
  })
})
