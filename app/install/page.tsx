'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import {
  IconArrowDown,
  IconBrandAndroid,
  IconBrandApple,
  IconBrandGithubFilled,
  IconBrandWindows,
  IconCheck,
  IconCopy,
  IconDeviceMobile,
  IconDownload,
  IconExternalLink,
  IconPackage,
  IconSparkles,
  IconTerminal2,
} from '@tabler/icons-react'
import {
  shouldShowV4DirectUpgradeNote,
  type AppArchId,
  type AppInstallerVariant,
  type AppPlatformId,
  type AppReleaseChannel,
  type AppReleasesSummary,
} from '@/lib/appReleases'
import LinuxGuide from './LinuxGuide'
import { InstallShowcase } from './InstallShowcase'

const APP_GITHUB_URL = 'https://github.com/xkinput/keytao-app'
const APP_RELEASES_URL = `${APP_GITHUB_URL}/releases`
const IOS_INSTALL_DOC_URL = 'https://github.com/xkinput/keytao-app/blob/main/docs/ios-install.md'
const SCHEME_GITHUB_RELEASES_URL = 'https://github.com/xkinput/KeyTao/releases/latest'
const SCHEME_GITEE_RELEASES_URL = 'https://gitee.com/xkinput/KeyTao/releases'

type PlatformId = AppPlatformId
type OSType = PlatformId | 'unknown'

interface PlatformRelease {
  version: string
  publishedAt?: string | null
  downloadUrl?: string | null
  downloadUrls: Record<string, string>
  size?: number | null
  sha256?: string | null
}

interface ReleaseInfo {
  version: string
  name: string
  publishedAt: string
  body: string
  cdn?: PlatformRelease | null
  github: PlatformRelease | null
  gitee: PlatformRelease | null
}

interface PlatformItem {
  id: PlatformId
  name: string
  engine: string
  artifact: string
  tip: string
  icon: React.ComponentType<{ className?: string }>
  extraLink?: { label: string; href: string; external?: boolean }
}

const PLATFORMS: PlatformItem[] = [
  {
    id: 'macos',
    name: 'macOS',
    engine: 'IMKit 原生输入法',
    artifact: 'macos-arm64.dmg · macos-x86_64.dmg',
    tip: 'Apple 芯片选 arm64，Intel 芯片选 x86_64。打开 DMG 运行安装包后，在系统输入源中添加 KeyTao。',
    icon: IconBrandApple,
  },
  {
    id: 'windows',
    name: 'Windows',
    engine: 'TSF 原生输入法',
    artifact: 'windows-x64-setup.exe',
    tip: '运行安装程序即可自动注册系统输入法与桌面工作台，支持开机自启与在线更新。',
    icon: IconBrandWindows,
  },
  {
    id: 'linux',
    name: 'Linux',
    engine: 'Wayland / XIM / IBus',
    artifact: 'linux-{x64,arm64}.{deb,rpm}',
    tip: '包内自带 librime、OpenCC 与 keytao-ime 守护进程，支持 KDE Plasma、GNOME 及主流桌面。',
    icon: IconTerminal2,
    extraLink: { label: '查看 Linux 启用指南 ↓', href: '#linux-guide' },
  },
  {
    id: 'android',
    name: 'Android',
    engine: 'InputMethodService',
    artifact: 'android-arm64-release.apk',
    tip: '安装 APK 后按应用内引导在系统设置中启用 KeyTao 键盘，支持悬浮键盘、自定义布局与语音听写。',
    icon: IconBrandAndroid,
  },
  {
    id: 'ios',
    name: 'iOS / iPadOS',
    engine: '原生键盘扩展',
    artifact: 'ios-arm64-unsigned.ipa',
    tip: '支持竖屏单手与横屏分离键盘，提供未签名 IPA，可参考官方说明完成签名与安装。',
    icon: IconDeviceMobile,
    extraLink: { label: 'iOS 签名与安装说明', href: IOS_INSTALL_DOC_URL, external: true },
  },
]

function detectClientOS(): OSType {
  if (typeof window === 'undefined') return 'unknown'
  const ua = window.navigator.userAgent.toLowerCase()
  const platform = window.navigator.platform.toLowerCase()
  if (ua.includes('android')) return 'android'
  if (ua.includes('iphone') || ua.includes('ipad') || ua.includes('ipod')) return 'ios'
  if (platform.includes('mac') || ua.includes('mac')) return 'macos'
  if (platform.includes('win') || ua.includes('win')) return 'windows'
  if (platform.includes('linux') || ua.includes('linux')) return 'linux'
  return 'unknown'
}

function detectInitialArch(os: OSType): AppArchId | null {
  if (typeof window === 'undefined') return null
  const ua = window.navigator.userAgent.toLowerCase()
  if (ua.includes('arm64') || ua.includes('aarch64')) return 'arm64'
  if (ua.includes('armv7') || ua.includes('armeabi')) return 'arm'
  if (ua.includes('x86_64') || ua.includes('win64') || ua.includes('x64') || ua.includes('amd64') || ua.includes('wow64')) {
    return 'x64'
  }
  if (os === 'macos' || os === 'android' || os === 'ios') return 'arm64'
  if (os === 'windows') return 'x64'
  return null
}

function formatBytes(bytes?: number | null): string | null {
  if (!bytes || bytes <= 0) return null
  const mb = bytes / (1024 * 1024)
  if (mb >= 1) return `${mb.toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function formatPublishDate(iso?: string | null): string | null {
  if (!iso) return null
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return null
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' }).format(parsed)
}

function formatPublishDateTime(iso?: string | null): string | null {
  if (!iso) return null
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return null
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(parsed)
}

async function fetchInstallJson<T>(url: string): Promise<T> {
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`)
  }
  return (await res.json()) as T
}

function pickPrimaryVariant(
  variants: readonly AppInstallerVariant[],
  archHint: AppArchId | null
): AppInstallerVariant | null {
  if (variants.length === 0) return null
  if (archHint) {
    const exactMatch = variants.find(v => v.arch === archHint)
    if (exactMatch) return exactMatch
  }
  return variants.find(v => v.recommended) ?? variants[0]
}

const emptySubscribe = () => () => {}

function detectSyncClientArch(): AppArchId | null {
  return detectInitialArch(detectClientOS())
}

export default function InstallPage() {
  const detectedOS = useSyncExternalStore<OSType>(emptySubscribe, detectClientOS, () => 'unknown')
  const syncArch = useSyncExternalStore<AppArchId | null>(
    emptySubscribe,
    detectSyncClientArch,
    () => null
  )
  const [highEntropyArch, setHighEntropyArch] = useState<AppArchId | null>(null)
  const detectedArch = highEntropyArch ?? syncArch
  const [manualPlatform, setManualPlatform] = useState<PlatformId | null>(null)
  const [manualChannel, setManualChannel] = useState<AppReleaseChannel | null>(null)
  const [linuxGuideOpen, setLinuxGuideOpen] = useState<boolean | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const channelRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const platformRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  const { data: appReleasesData, isLoading: loadingAppReleases } = useSWR<AppReleasesSummary>(
    '/api/install/app-release',
    fetchInstallJson
  )
  const { data: releaseInfoData, isLoading: loadingRelease } = useSWR<ReleaseInfo>(
    '/api/install/latest-release',
    fetchInstallJson
  )
  const appReleases = appReleasesData ?? null
  const releaseInfo = releaseInfoData ?? null

  const selectedPlatformId: PlatformId =
    manualPlatform ?? (detectedOS === 'unknown' ? 'macos' : detectedOS)
  const selectedPlatform = PLATFORMS.find(p => p.id === selectedPlatformId) ?? PLATFORMS[0]

  useEffect(() => {
    let active = true
    const uaData = (
      window.navigator as Navigator & {
        userAgentData?: {
          getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string; bitness?: string }>
        }
      }
    ).userAgentData
    if (uaData?.getHighEntropyValues) {
      uaData
        .getHighEntropyValues(['architecture', 'bitness'])
        .then(values => {
          if (!active) return
          const arch = (values.architecture || '').toLowerCase()
          const bitness = values.bitness || ''
          if (arch.includes('arm')) {
            setHighEntropyArch(bitness === '32' ? 'arm' : 'arm64')
          } else if (arch.includes('x86')) {
            setHighEntropyArch('x64')
          }
        })
        .catch(() => {})
    }
    return () => {
      active = false
    }
  }, [])

  const hasStableApp = Boolean(appReleases?.stable)
  const hasAlphaApp = Boolean(appReleases?.alpha)
  const showV4DirectUpgradeNote = shouldShowV4DirectUpgradeNote(appReleases)
  const isLinuxGuideOpen = linuxGuideOpen ?? (detectedOS === 'linux' || selectedPlatformId === 'linux')

  function handleRadioArrow<T extends string>(
    e: React.KeyboardEvent,
    items: readonly T[],
    currentIndex: number,
    select: (next: T) => void,
    refs: React.MutableRefObject<Record<string, HTMLButtonElement | null>>
  ) {
    let nextIdx: number | null = null
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (currentIndex + 1) % items.length
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (currentIndex - 1 + items.length) % items.length
    else if (e.key === 'Home') nextIdx = 0
    else if (e.key === 'End') nextIdx = items.length - 1
    if (nextIdx !== null) {
      e.preventDefault()
      const next = items[nextIdx]
      select(next)
      refs.current[next]?.focus()
    }
  }
  const showChannelToggle =
    hasStableApp &&
    hasAlphaApp &&
    appReleases?.alpha?.tag !== appReleases?.stable?.tag

  const activeChannel: AppReleaseChannel =
    manualChannel && ((manualChannel === 'stable' && hasStableApp) || (manualChannel === 'alpha' && hasAlphaApp))
      ? manualChannel
      : (appReleases?.defaultChannel ?? 'stable')

  const activeAppRelease =
    activeChannel === 'stable'
      ? (appReleases?.stable ?? appReleases?.alpha ?? null)
      : (appReleases?.alpha ?? appReleases?.stable ?? null)

  const platformVariants = activeAppRelease?.platforms[selectedPlatform.id] ?? []
  const archForPlatform = selectedPlatform.id === detectedOS ? detectedArch : null
  const primaryVariant = pickPrimaryVariant(platformVariants, archForPlatform)
  const otherVariants = primaryVariant
    ? platformVariants.filter(v => v.id !== primaryVariant.id)
    : platformVariants
  const appPublishedText = formatPublishDate(activeAppRelease?.publishedAt)

  const cdnSchemeUrl = releaseInfo?.cdn?.downloadUrl || null
  const giteeDirectUrl =
    releaseInfo?.gitee?.downloadUrl || releaseInfo?.gitee?.downloadUrls?.macos || null
  const githubDirectUrl =
    releaseInfo?.github?.downloadUrl || releaseInfo?.github?.downloadUrls?.macos || null

  const giteeDownloadHref = giteeDirectUrl
    ? `/api/install/download?url=${encodeURIComponent(giteeDirectUrl)}`
    : SCHEME_GITEE_RELEASES_URL
  const githubDownloadHref = githubDirectUrl
    ? `/api/install/download?url=${encodeURIComponent(githubDirectUrl)}`
    : SCHEME_GITHUB_RELEASES_URL

  const primaryScheme =
    cdnSchemeUrl && releaseInfo?.cdn
      ? {
          href: cdnSchemeUrl,
          copyUrl: cdnSchemeUrl,
          version: releaseInfo.cdn.version,
          publishedAt: releaseInfo.cdn.publishedAt ?? null,
          size: releaseInfo.cdn.size ?? null,
        }
      : giteeDirectUrl && releaseInfo?.gitee
        ? {
            href: giteeDownloadHref,
            copyUrl: giteeDirectUrl,
            version: releaseInfo.gitee.version,
            publishedAt: releaseInfo.gitee.publishedAt ?? null,
            size: releaseInfo.gitee.size ?? null,
          }
        : githubDirectUrl && releaseInfo?.github
          ? {
              href: githubDownloadHref,
              copyUrl: githubDirectUrl,
              version: releaseInfo.github.version,
              publishedAt: releaseInfo.github.publishedAt ?? null,
              size: releaseInfo.github.size ?? null,
            }
          : null

  const primarySchemeVersion = primaryScheme?.version || ''
  const primarySchemeSize = formatBytes(primaryScheme?.size)
  const publishedText = formatPublishDateTime(primaryScheme?.publishedAt)
  const preferredSchemeCopyUrl = primaryScheme?.copyUrl ?? null

  async function copyLink(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedKey(key)
      setTimeout(() => setCopiedKey(cur => (cur === key ? null : cur)), 1800)
    } catch {
      // Ignore clipboard failures
    }
  }

  const ActivePlatformIcon = selectedPlatform.icon

  return (
    <main className="min-h-dvh pb-16 pt-6 sm:pt-8">
      <div className="app-container space-y-6">
        {/* Compact Header */}
        <header className="flex flex-col gap-4 border-b border-default-200/70 pb-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-2xl space-y-2">
            <div className="page-kicker">KEYTAO 输入法 · 开源跨平台客户端</div>
            <h1 className="text-balance text-2xl font-bold tracking-tight text-foreground sm:text-3xl lg:text-[2.1rem]">
              下载 KeyTao 输入法
            </h1>
            <p className="text-sm leading-relaxed text-default-600">
              支持 macOS、Windows、Linux、Android 和 iOS，五个系统用同一个 App。拼音、双拼、键道6 等方案可以直接下载，主题和键位都能自己改。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href="#download-side"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary px-3.5 text-xs font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-95 active:scale-[0.98] lg:hidden"
            >
              选择系统下载
              <IconArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
            <a
              href="#rime-package"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-default-200 bg-content1 px-3.5 text-xs font-medium text-foreground transition-colors hover:border-default-400 hover:bg-content2 active:scale-[0.98]"
            >
              <IconPackage className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              Rime 方案包
            </a>
            <Link
              href="/ai"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-primary/30 bg-primary/10 px-3.5 text-xs font-semibold text-primary transition-colors hover:bg-primary/16 active:scale-[0.98]"
            >
              <IconSparkles className="h-3.5 w-3.5" aria-hidden="true" />
              了解 KeyTao AI
            </Link>
            <a
              href={APP_GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-default-200 bg-content1 px-3.5 text-xs font-medium text-foreground transition-colors hover:border-default-400 hover:bg-content2 active:scale-[0.98]"
            >
              <IconBrandGithubFilled className="h-3.5 w-3.5" aria-hidden="true" />
              App GitHub
            </a>
          </div>
        </header>

        {/* Main 2-Column Layout: Left Showcase (Overview + Themes + Keyboard) | Right Sticky Download Side */}
        <div className="grid grid-cols-1 items-start gap-7 lg:grid-cols-[minmax(0,1fr)_375px] xl:grid-cols-[minmax(0,1fr)_395px]">
          {/* Left Main Column */}
          <div className="min-w-0 space-y-6">
            <InstallShowcase />

            {/* Linux Enablement Guide (Collapsible; auto-open on Linux) */}
            <section id="linux-guide" aria-labelledby="linux-guide-heading">
              <details
                open={isLinuxGuideOpen}
                onToggle={e => setLinuxGuideOpen(e.currentTarget.open)}
                className="surface-panel group rounded-2xl p-5"
              >
                <summary
                  id="linux-guide-heading"
                  className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 text-sm font-bold text-foreground sm:text-base"
                >
                  <span className="inline-flex items-center gap-2">
                    <IconTerminal2 className="h-4.5 w-4.5 text-primary" aria-hidden="true" />
                    Linux 桌面环境启用指南（KDE Wayland / GNOME IBus / X11）
                  </span>
                  <span className="text-xs font-medium text-primary group-open:hidden">展开步骤</span>
                  <span className="hidden text-xs font-medium text-default-500 group-open:inline">收起</span>
                </summary>
                <div className="mt-4 grid gap-4 border-t border-default-200/70 pt-4">
                  <LinuxGuide />
                </div>
              </details>
            </section>
          </div>

          {/* Right Side: Platform Selector + Standalone Rime Scheme Package */}
          <aside
            id="download-side"
            aria-label="选择系统平台与下载"
            className="flex flex-col gap-4 lg:self-start"
          >
            {/* 1. Platform Selector & Client Download Card */}
            <section className="control-island shrink-0 rounded-2xl p-4 sm:p-5">
              <div className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-foreground">选择您的系统平台</h2>
                    <p className="mt-0.5 text-[11px] text-default-500">
                      原生客户端开箱即用 · 按系统自动匹配安装包
                    </p>
                  </div>

                  {activeAppRelease && (
                    <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-primary">
                      {activeAppRelease.tag}
                    </span>
                  )}
                </div>

                {/* Release Channel Switcher (Stable / Alpha) */}
                {showChannelToggle && (
                  <div
                    role="radiogroup"
                    aria-label="客户端发布通道"
                    className="grid grid-cols-2 gap-1 rounded-xl border border-default-200/80 bg-background/70 p-1"
                  >
                    <button
                      ref={el => { channelRefs.current.stable = el }}
                      type="button"
                      role="radio"
                      aria-checked={activeChannel === 'stable'}
                      tabIndex={activeChannel === 'stable' ? 0 : -1}
                      onKeyDown={e => handleRadioArrow(e, ['stable', 'alpha'], 0, setManualChannel, channelRefs)}
                      onClick={() => setManualChannel('stable')}
                      className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-semibold transition-all ${
                        activeChannel === 'stable'
                          ? 'bg-primary text-primary-foreground shadow-xs'
                          : 'text-default-600 hover:text-foreground'
                      }`}
                    >
                      <span className="shrink-0">正式版</span>
                      {appReleases?.stable && (
                        <span className="truncate font-mono text-[10px] opacity-85">
                          {appReleases.stable.tag}
                        </span>
                      )}
                    </button>
                    <button
                      ref={el => { channelRefs.current.alpha = el }}
                      type="button"
                      role="radio"
                      aria-checked={activeChannel === 'alpha'}
                      tabIndex={activeChannel === 'alpha' ? 0 : -1}
                      onKeyDown={e => handleRadioArrow(e, ['stable', 'alpha'], 1, setManualChannel, channelRefs)}
                      onClick={() => setManualChannel('alpha')}
                      className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-semibold transition-all ${
                        activeChannel === 'alpha'
                          ? 'bg-primary text-primary-foreground shadow-xs'
                          : 'text-default-600 hover:text-foreground'
                      }`}
                    >
                      <span className="shrink-0">测试版</span>
                      {appReleases?.alpha && (
                        <span className="truncate font-mono text-[10px] opacity-85">
                          {appReleases.alpha.tag}
                        </span>
                      )}
                    </button>
                  </div>
                )}

                {/* Compact Platform Switcher List */}
                <div
                  role="radiogroup"
                  aria-label="系统平台列表"
                  className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-2"
                >
                  {PLATFORMS.map((item, idx) => {
                    const Icon = item.icon
                    const isSelected = item.id === selectedPlatformId
                    const isDetected = item.id === detectedOS
                    return (
                      <button
                        key={item.id}
                        ref={el => { platformRefs.current[item.id] = el }}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        tabIndex={isSelected ? 0 : -1}
                        onKeyDown={e =>
                          handleRadioArrow(
                            e,
                            PLATFORMS.map(p => p.id),
                            idx,
                            setManualPlatform,
                            platformRefs
                          )
                        }
                        onClick={() => setManualPlatform(item.id)}
                        className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left transition-all ${
                          isSelected
                            ? 'border-primary bg-primary/10 text-primary ring-1 ring-primary/50'
                            : 'border-default-200 bg-background/80 text-default-700 hover:border-default-400 hover:text-foreground'
                        }`}
                      >
                        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1 truncate text-xs font-semibold">
                            <span>{item.name}</span>
                            {isDetected && (
                              <span className="rounded bg-primary/15 px-1 py-0.5 text-[9.5px] leading-none text-primary">
                                当前
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    )
                  })}
                </div>

                {/* Selected Platform Detail Panel */}
                <div className="space-y-3 rounded-xl border border-default-200/80 bg-background/85 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                        <ActivePlatformIcon className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-bold text-foreground">
                            {selectedPlatform.name}
                          </span>
                          {detectedOS === selectedPlatform.id && (
                            <span className="rounded-md bg-primary/12 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                              当前系统
                            </span>
                          )}
                          {activeAppRelease?.prerelease && (
                            <span className="rounded-md bg-warning/15 px-1.5 py-0.5 text-[10px] font-semibold text-warning-700 dark:text-warning">
                              测试版
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-default-500">
                          {selectedPlatform.engine}
                          {appPublishedText ? ` · 更新于 ${appPublishedText}` : ''}
                        </p>
                      </div>
                    </div>
                  </div>

                  <code className="block truncate rounded-lg border border-default-200/80 bg-content2/60 px-2.5 py-1.5 font-mono text-[11px] text-default-700">
                    {primaryVariant ? primaryVariant.assetName : selectedPlatform.artifact}
                  </code>

                  <p className="text-xs leading-relaxed text-default-600">
                    {selectedPlatform.tip}
                  </p>

                  {showV4DirectUpgradeNote && (
                    <p className="text-[11px] leading-relaxed text-default-500">
                      4.0 可以直接覆盖安装，不用先卸载旧版本。
                    </p>
                  )}

                  {primaryVariant ? (
                    <a
                      href={primaryVariant.url}
                      className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-primary px-3.5 text-center text-xs font-semibold text-primary-foreground shadow-sm transition-all hover:opacity-95 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:text-sm"
                    >
                      <IconDownload className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">
                        下载 · {primaryVariant.shortLabel}
                      </span>
                      {formatBytes(primaryVariant.size) && (
                        <span className="shrink-0 rounded-md bg-primary-foreground/18 px-1.5 py-0.5 font-mono text-[10.5px] font-medium">
                          {formatBytes(primaryVariant.size)}
                        </span>
                      )}
                    </a>
                  ) : (
                    <a
                      href={activeAppRelease?.releaseUrl || APP_RELEASES_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-primary px-3.5 text-center text-xs font-semibold text-primary-foreground shadow-sm transition-all hover:opacity-95 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:text-sm"
                    >
                      <IconDownload className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">
                        {loadingAppReleases
                          ? `正在获取 ${selectedPlatform.name} 安装包…`
                          : `前往下载 ${selectedPlatform.name} 客户端`}
                      </span>
                      {!loadingAppReleases && (
                        <IconExternalLink className="h-3.5 w-3.5 shrink-0 opacity-80" aria-hidden="true" />
                      )}
                    </a>
                  )}

                  {/* Other installer variants not on the main button */}
                  {otherVariants.length > 0 && (
                    <div className="space-y-1.5 pt-0.5">
                      <div className="text-[11px] font-medium text-default-500">
                        其他安装包
                      </div>
                      <div className={otherVariants.length === 1 ? 'grid grid-cols-1 gap-1.5' : 'grid grid-cols-2 gap-1.5'}>
                        {otherVariants.map(variant => {
                          const sizeLabel = formatBytes(variant.size)
                          return (
                            <a
                              key={variant.id}
                              href={variant.url}
                              aria-label={`下载 ${selectedPlatform.name} ${variant.label}${activeAppRelease?.tag ? ` (${activeAppRelease.tag})` : ''}`}
                              className="flex min-h-8 items-center justify-between gap-1.5 rounded-lg border border-default-200 bg-background px-2.5 py-1.5 text-[11px] font-medium text-default-700 transition-colors hover:border-default-400 hover:bg-content2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                            >
                              <span className="truncate font-semibold">{variant.shortLabel}</span>
                              {sizeLabel && (
                                <span className="shrink-0 font-mono text-[10px] opacity-75">
                                  {sizeLabel}
                                </span>
                              )}
                            </a>
                          )
                        })}
                      </div>
                    </div>
                  )}

                  {/* Alternatives + Copy Link */}
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-default-200/70 pt-2 text-[11px] text-default-500">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                      <span className="text-default-400">备选</span>
                      <a
                        href={
                          primaryVariant?.fallbackUrl ||
                          activeAppRelease?.releaseUrl ||
                          APP_RELEASES_URL
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-8 items-center rounded px-0.5 font-medium text-default-600 transition-colors hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-6"
                      >
                        GitHub
                      </a>
                      <a
                        href={APP_RELEASES_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-8 items-center rounded px-0.5 text-default-500 transition-colors hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-6"
                      >
                        历史版本
                      </a>
                    </div>

                    {primaryVariant && (
                      <button
                        type="button"
                        onClick={() => copyLink('app-url', primaryVariant.url)}
                        className="inline-flex min-h-8 items-center gap-1 rounded-md border border-default-200 bg-background px-2 text-[11px] font-medium text-default-700 transition-colors hover:border-default-400 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-6"
                      >
                        {copiedKey === 'app-url' ? (
                          <>
                            <IconCheck className="h-3 w-3 text-success" aria-hidden="true" />
                            已复制
                          </>
                        ) : (
                          <>
                            <IconCopy className="h-3 w-3" aria-hidden="true" />
                            复制链接
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  {selectedPlatform.extraLink && (
                    <div className="text-center">
                      {selectedPlatform.extraLink.external ? (
                        <a
                          href={selectedPlatform.extraLink.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-8 items-center gap-1 rounded px-1 text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-6"
                        >
                          {selectedPlatform.extraLink.label}
                          <IconExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      ) : (
                        <a
                          href={selectedPlatform.extraLink.href}
                          onClick={() => {
                            if (selectedPlatform.extraLink?.href === '#linux-guide') {
                              setLinuxGuideOpen(true)
                            }
                          }}
                          className="inline-flex min-h-8 items-center rounded px-1 text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-6"
                        >
                          {selectedPlatform.extraLink.label}
                        </a>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* 2. Standalone KeyTao Rime Scheme Package Download Card */}
            <section
              id="rime-package"
              aria-labelledby="rime-package-heading"
              className="surface-panel shrink-0 space-y-3.5 rounded-2xl p-4 sm:p-5"
            >
              <div className="space-y-1.5">
                <div className="flex min-h-6 flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <IconPackage className="h-4 w-4 text-primary" aria-hidden="true" />
                    <h2 id="rime-package-heading" className="text-sm font-bold text-foreground">
                      KeyTao Rime 方案包
                    </h2>
                  </div>
                  {primarySchemeVersion && (
                    <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-primary">
                      {primarySchemeVersion}
                    </span>
                  )}
                </div>
                <p className="text-xs leading-relaxed text-default-600">
                  需离线导入 KeyTao App 或在其他 Rime 引擎使用键道6词库时，可直接下载通用压缩包（
                  <code className="font-mono text-[11px] text-foreground">keytao-v*.zip</code>）。
                </p>
                {publishedText ? (
                  <p className="min-h-4 text-[11px] text-default-400">最近更新：{publishedText}</p>
                ) : loadingRelease ? (
                  <p className="min-h-4 text-[11px] text-default-400" aria-hidden="true">
                    {'\u00A0'}
                  </p>
                ) : null}
              </div>

              <a
                href={loadingRelease ? SCHEME_GITHUB_RELEASES_URL : (primaryScheme?.href ?? SCHEME_GITHUB_RELEASES_URL)}
                target={loadingRelease || !primaryScheme ? '_blank' : undefined}
                rel={
                  loadingRelease || !primaryScheme
                    ? 'noopener noreferrer'
                    : undefined
                }
                className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-primary px-3.5 text-center text-xs font-semibold text-primary-foreground shadow-sm transition-all hover:opacity-95 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:text-sm"
              >
                <IconDownload className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {loadingRelease
                    ? '正在获取方案包…'
                    : !primaryScheme
                      ? '前往下载方案包'
                      : primarySchemeVersion
                        ? `下载 ${primarySchemeVersion}`
                        : '下载方案包'}
                </span>
                {!loadingRelease && primarySchemeSize && (
                  <span className="shrink-0 rounded-md bg-primary-foreground/18 px-1.5 py-0.5 font-mono text-[10.5px] font-medium">
                    {primarySchemeSize}
                  </span>
                )}
                {!loadingRelease && !primaryScheme && (
                  <IconExternalLink className="h-3.5 w-3.5 shrink-0 opacity-80" aria-hidden="true" />
                )}
              </a>

              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-default-200/70 pt-2 text-[11px] text-default-500">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                  <span className="text-default-400">备选</span>
                  <a
                    href={giteeDownloadHref}
                    target={giteeDirectUrl ? undefined : '_blank'}
                    rel={giteeDirectUrl ? undefined : 'noopener noreferrer'}
                    className="inline-flex min-h-8 items-center rounded px-0.5 font-medium text-default-600 transition-colors hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-6"
                  >
                    Gitee
                  </a>
                  <a
                    href={githubDownloadHref}
                    target={githubDirectUrl ? undefined : '_blank'}
                    rel={githubDirectUrl ? undefined : 'noopener noreferrer'}
                    className="inline-flex min-h-8 items-center rounded px-0.5 font-medium text-default-600 transition-colors hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-6"
                  >
                    GitHub
                  </a>
                  <a
                    href="/api/install/ios-latest"
                    className="inline-flex min-h-8 items-center rounded px-0.5 text-default-500 transition-colors hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-6"
                  >
                    最新版直链
                  </a>
                </div>

                {preferredSchemeCopyUrl && (
                  <button
                    type="button"
                    onClick={() => copyLink('scheme-url', preferredSchemeCopyUrl)}
                    className="inline-flex min-h-8 items-center gap-1 rounded-md border border-default-200 bg-background px-2 text-[11px] font-medium text-default-700 transition-colors hover:border-default-400 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-6"
                  >
                    {copiedKey === 'scheme-url' ? (
                      <>
                        <IconCheck className="h-3 w-3 text-success" aria-hidden="true" />
                        已复制
                      </>
                    ) : (
                      <>
                        <IconCopy className="h-3 w-3" aria-hidden="true" />
                        复制链接
                      </>
                    )}
                  </button>
                )}
              </div>
            </section>
          </aside>
        </div>
      </div>
    </main>
  )
}
