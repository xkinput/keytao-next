'use client'

import { useCallback, useRef, useState } from 'react'
import Link from 'next/link'
import {
  IconArrowRight,
  IconCpu,
  IconDeviceDesktop,
  IconKeyboard,
  IconMoon,
  IconPalette,
  IconSparkles,
  IconSun,
  IconWand,
} from '@tabler/icons-react'

type MainTab = 'overview' | 'theme' | 'effects' | 'keyboard' | 'schemes' | 'ai'
type PreviewTheme = 'auto' | 'light' | 'dark'
type ShotStage = 'desktop' | 'phone' | 'keyboard' | 'candidate'

interface StillShot {
  kind: 'still'
  id: string
  label: string
  lightSrc: string
  darkSrc: string
  width: number
  height: number
  alt: string
  caption: string
  stage: ShotStage
}

interface AnimationShot {
  kind: 'animation'
  id: string
  label: string
  animSrc: string
  stillSrc: string
  width: number
  height: number
  alt: string
  caption: string
}

type ShowcaseShot = StillShot | AnimationShot

const ASSET_BASE = '/images/keytao-app/v4'

function stillShot(
  name: string,
  label: string,
  width: number,
  height: number,
  alt: string,
  caption: string,
  stage: ShotStage = 'desktop',
): StillShot {
  return {
    kind: 'still',
    id: `${name}-still`,
    label,
    lightSrc: `${ASSET_BASE}/${name}-light.webp`,
    darkSrc: `${ASSET_BASE}/${name}-dark.webp`,
    width,
    height,
    alt,
    caption,
    stage,
  }
}

function animShot(
  name: string,
  label: string,
  width: number,
  height: number,
  alt: string,
  caption: string,
): AnimationShot {
  return {
    kind: 'animation',
    id: `${name}-anim`,
    label,
    animSrc: `${ASSET_BASE}/${name}.anim.webp`,
    stillSrc: `${ASSET_BASE}/${name}.webp`,
    width,
    height,
    alt,
    caption,
  }
}

const MAIN_TABS: { key: MainTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { key: 'overview', label: '总览', icon: IconDeviceDesktop },
  { key: 'theme', label: '主题编辑', icon: IconPalette },
  { key: 'effects', label: '按键特效', icon: IconWand },
  { key: 'keyboard', label: '键盘与候选', icon: IconKeyboard },
  { key: 'schemes', label: '方案与引擎', icon: IconCpu },
  { key: 'ai', label: 'AI', icon: IconSparkles },
]

const OVERVIEW_DESKTOP = stillShot(
  'desktop',
  '桌面端',
  1280,
  800,
  'KeyTao 4.0 桌面端输入页，包含当前方案、试打区与下方方案库',
  '桌面端在同一页面展示当前方案、试打区与方案库，Windows、macOS 和 Linux 体验一致。',
)

const OVERVIEW_PHONE = stillShot(
  'phone',
  '手机端',
  390,
  844,
  'KeyTao 4.0 手机端输入页与触控键盘预览',
  '手机端在输入页同步显示键盘预览，Android 和 iOS 沿用同一套结构。',
  'phone',
)

const TAB_SHOTS: Record<Exclude<MainTab, 'overview'>, readonly ShowcaseShot[]> = {
  theme: [
    animShot(
      'theme-editing',
      '编辑演示',
      760,
      475,
      'KeyTao 4.0 主题编辑动态演示，调整强调色、圆角、阴影、字号与背景图',
      '调整强调色、圆角、阴影、字号或背景图时，键盘与候选栏会立即跟随更新。',
    ),
    stillShot(
      'editor-desktop',
      '桌面编辑器',
      1280,
      800,
      'KeyTao 4.0 桌面端主题编辑器，同时显示手机键盘与电脑候选栏预览',
      '桌面端主题编辑器同时预览手机键盘与电脑候选栏，并可选用系统里已安装的字体。',
    ),
    stillShot(
      'editor-phone',
      '手机编辑器',
      390,
      844,
      'KeyTao 4.0 手机端主题编辑器，顶部固定显示实时预览',
      '手机端将实时预览固定在顶部，配色、边距与透明度等细节都能逐项微调。',
      'phone',
    ),
    stillShot(
      'skin',
      '主题库',
      1280,
      800,
      'KeyTao 4.0 桌面端主题库页面，展示多套不同风格的主题',
      '主题库内置多套浅色与深色主题，点选即可切换并在本地继续调整。',
    ),
  ],
  effects: [
    animShot(
      'press-effects',
      '按键特效演示',
      760,
      475,
      'KeyTao 4.0 触控键盘按键特效动态演示，展示键帽特效、叠加特效与邻键特效组合',
      '触控键盘的按键特效支持组合键帽特效、叠加特效与邻键特效，打字时即时反馈。',
    ),
  ],
  keyboard: [
    stillShot(
      'keyboard',
      '触控键盘',
      1170,
      846,
      'KeyTao 4.0 触控键盘与顶部候选栏，采用 KeyTao 默认主题',
      '触控键盘采用 KeyTao 默认主题，顶部候选栏直接显示当前候选项。',
      'keyboard',
    ),
    stillShot(
      'candidate',
      '桌面候选栏',
      1287,
      144,
      'KeyTao 4.0 桌面端横排候选栏，显示六个候选项',
      '桌面横排候选栏清晰排布候选项，配色与字体随当前主题同步生效。',
      'candidate',
    ),
    stillShot(
      'layout-editor',
      '布局编辑器',
      1280,
      800,
      'KeyTao 4.0 键盘布局编辑器，选中单个按键进行参数编辑',
      '键盘布局编辑器可选中单个按键，单独修改键位内容与触发行为。',
    ),
  ],
  schemes: [
    stillShot(
      'library',
      '方案库',
      1280,
      800,
      'KeyTao 4.0 桌面端方案库页面，支持 Rime 与 ime-jd 引擎方案',
      '方案库同时接入 Rime 与 ime-jd 两套引擎，可在应用内挑选和切换输入方案。',
    ),
  ],
  ai: [
    animShot(
      'ai',
      '功能演示',
      760,
      475,
      'KeyTao 4.0 AI 功能动态演示，依次展示联想、纠错、实时翻译与润色',
      '依次演示联想、纠错、实时翻译与润色四项 AI 功能，全部可选开启，需登录并按额度使用。',
    ),
    stillShot(
      'ai',
      'AI 页面',
      1280,
      800,
      'KeyTao 4.0 桌面端 AI 设置页面，管理联想、纠错、实时翻译与润色开关',
      '在 AI 页面按需开关联想、纠错、实时翻译与润色，并查看登录状态与剩余额度。',
    ),
  ],
}

const QUICK_HIGHLIGHTS = [
  { icon: IconDeviceDesktop, label: '五系统统一客户端，桌面与移动一致体验' },
  { icon: IconPalette, label: '双端实时主题编辑，可选用系统里已安装的字体' },
  { icon: IconCpu, label: 'Rime 与 ime-jd 双引擎，触控键盘支持组合按键特效' },
  { icon: IconSparkles, label: '可选 AI 联想、纠错、实时翻译与润色（需登录，含额度）' },
]

function ThemedShot({
  shot,
  previewTheme,
  className,
  priority = false,
}: {
  shot: StillShot
  previewTheme: PreviewTheme
  className?: string
  priority?: boolean
}) {
  const imgProps = priority
    ? { fetchPriority: 'high' as const, decoding: 'async' as const }
    : { loading: 'lazy' as const, decoding: 'async' as const }

  if (previewTheme === 'light') {
    return (
      /* eslint-disable-next-line @next/next/no-img-element */
      <img
        src={shot.lightSrc}
        alt={shot.alt}
        width={shot.width}
        height={shot.height}
        className={className}
        {...imgProps}
      />
    )
  }

  if (previewTheme === 'dark') {
    return (
      /* eslint-disable-next-line @next/next/no-img-element */
      <img
        src={shot.darkSrc}
        alt={shot.alt}
        width={shot.width}
        height={shot.height}
        className={className}
        {...imgProps}
      />
    )
  }

  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={shot.lightSrc}
        alt={shot.alt}
        width={shot.width}
        height={shot.height}
        className={`block dark:hidden ${className ?? ''}`}
        {...imgProps}
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={shot.darkSrc}
        alt={shot.alt}
        width={shot.width}
        height={shot.height}
        className={`hidden dark:block ${className ?? ''}`}
        {...imgProps}
      />
    </>
  )
}

function AnimatedShot({ shot, className }: { shot: AnimationShot; className?: string }) {
  return (
    <picture className="flex h-full w-full items-center justify-center">
      <source srcSet={shot.stillSrc} media="(prefers-reduced-motion: reduce)" type="image/webp" />
      <img
        src={shot.animSrc}
        alt={shot.alt}
        width={shot.width}
        height={shot.height}
        loading="lazy"
        decoding="async"
        className={className}
      />
    </picture>
  )
}

function shotImageClass(shot: ShowcaseShot): string {
  if (shot.kind === 'animation') {
    return 'h-full w-full rounded-lg object-contain'
  }
  switch (shot.stage) {
    case 'phone':
      return 'h-full w-auto max-w-full rounded-lg object-contain'
    case 'keyboard':
      return 'max-h-full w-auto max-w-full rounded-lg object-contain'
    case 'candidate':
      return 'max-h-full w-full max-w-[640px] rounded-lg object-contain'
    default:
      return 'h-full w-full rounded-lg object-contain'
  }
}

export function InstallShowcase() {
  const [activeTab, setActiveTab] = useState<MainTab>('overview')
  const [previewTheme, setPreviewTheme] = useState<PreviewTheme>('auto')
  const [subIndices, setSubIndices] = useState<Record<Exclude<MainTab, 'overview'>, number>>({
    theme: 0,
    effects: 0,
    keyboard: 0,
    schemes: 0,
    ai: 0,
  })

  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const onTabKeyDown = useCallback((e: React.KeyboardEvent, idx: number) => {
    let next: number | null = null
    if (e.key === 'ArrowRight') next = (idx + 1) % MAIN_TABS.length
    else if (e.key === 'ArrowLeft') next = (idx - 1 + MAIN_TABS.length) % MAIN_TABS.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = MAIN_TABS.length - 1
    if (next !== null) {
      e.preventDefault()
      const key = MAIN_TABS[next].key
      setActiveTab(key)
      tabRefs.current[key]?.focus()
    }
  }, [])

  const activeShots = activeTab === 'overview' ? null : TAB_SHOTS[activeTab]
  const activeShotIndex = activeTab === 'overview' ? 0 : subIndices[activeTab]
  const currentShot = activeShots ? activeShots[activeShotIndex] : null
  const supportsThemeToggle = activeTab === 'overview' || currentShot?.kind === 'still'

  const setCurrentSubIndex = (tab: Exclude<MainTab, 'overview'>, idx: number) => {
    setSubIndices(prev => (prev[tab] === idx ? prev : { ...prev, [tab]: idx }))
  }

  return (
    <div className="min-w-0 space-y-4">
      {/* Single Unified Tabbed Showcase Card */}
      <section aria-label="KeyTao 4.0 界面预览" className="surface-panel overflow-hidden rounded-2xl">
        {/* Top Tab Bar + Optional Light/Dark Switch */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-default-200/80 bg-content2/45 px-3 py-2.5 sm:px-4">
          <div
            role="tablist"
            aria-label="KeyTao 功能预览切换"
            className="flex items-center gap-1 overflow-x-auto pb-0.5 sm:pb-0"
          >
            {MAIN_TABS.map((tab, idx) => {
              const Icon = tab.icon
              const selected = activeTab === tab.key
              return (
                <button
                  key={tab.key}
                  ref={el => { tabRefs.current[tab.key] = el }}
                  id={`install-tab-${tab.key}`}
                  role="tab"
                  type="button"
                  aria-selected={selected}
                  aria-controls={`install-panel-${tab.key}`}
                  tabIndex={selected ? 0 : -1}
                  onKeyDown={e => onTabKeyDown(e, idx)}
                  onClick={() => setActiveTab(tab.key)}
                  className={`relative inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary ${
                    selected
                      ? 'bg-primary/12 text-primary'
                      : 'text-default-600 hover:bg-content2 hover:text-foreground'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{tab.label}</span>
                  {selected && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-2 bottom-0 border-b-2 border-primary"
                    />
                  )}
                </button>
              )
            })}
          </div>

          {supportsThemeToggle && (
            <div
              role="group"
              aria-label="预览浅深色切换"
              className="inline-flex shrink-0 rounded-lg border border-default-200 bg-background p-0.5 text-[11px]"
            >
              {(
                [
                  ['auto', '自动'],
                  ['light', '浅色'],
                  ['dark', '深色'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={previewTheme === mode}
                  onClick={() => setPreviewTheme(mode)}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors ${
                    previewTheme === mode
                      ? 'bg-primary text-primary-foreground'
                      : 'text-default-600 hover:text-foreground'
                  }`}
                >
                  {mode === 'light' && <IconSun className="h-3 w-3" aria-hidden="true" />}
                  {mode === 'dark' && <IconMoon className="h-3 w-3" aria-hidden="true" />}
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Tab Panel Body */}
        <div
          id={`install-panel-${activeTab}`}
          role="tabpanel"
          aria-labelledby={`install-tab-${activeTab}`}
          className="space-y-3 p-4 sm:p-5"
        >
          {activeTab === 'overview' ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,11fr)_minmax(0,4fr)] sm:gap-3">
              <figure className="space-y-2">
                <div className="flex aspect-[16/10] w-full items-center justify-center overflow-hidden rounded-xl border border-default-200/80 bg-content2/30 p-1.5 sm:p-2">
                  <ThemedShot
                    shot={OVERVIEW_DESKTOP}
                    previewTheme={previewTheme}
                    priority
                    className="h-full w-full rounded-lg object-contain"
                  />
                </div>
                <figcaption className="text-xs leading-relaxed text-default-600">
                  {OVERVIEW_DESKTOP.caption}
                </figcaption>
              </figure>

              <figure className="space-y-2">
                <div className="mx-auto flex aspect-[390/844] w-full max-w-[220px] items-center justify-center overflow-hidden rounded-xl border border-default-200/80 bg-content2/30 p-1.5 sm:mx-0 sm:aspect-[32/55] sm:max-w-none sm:p-2">
                  <ThemedShot
                    shot={OVERVIEW_PHONE}
                    previewTheme={previewTheme}
                    priority
                    className="h-full w-full rounded-lg object-contain"
                  />
                </div>
                <figcaption className="text-xs leading-relaxed text-default-600">
                  {OVERVIEW_PHONE.caption}
                </figcaption>
              </figure>
            </div>
          ) : currentShot && activeShots ? (
            <div className="space-y-3">
              {activeShots.length > 1 && (
                <div className="flex flex-wrap gap-1.5">
                  {activeShots.map((item, idx) => (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={activeShotIndex === idx}
                      onClick={() => setCurrentSubIndex(activeTab, idx)}
                      className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                        activeShotIndex === idx
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-default-200 bg-background text-default-700 hover:border-default-400'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}

              <figure className="space-y-2.5">
                <div
                  className={`flex max-h-[420px] w-full items-center justify-center overflow-hidden rounded-xl border border-default-200/80 bg-content2/30 p-2 sm:p-3 ${
                    currentShot.kind === 'still' && currentShot.stage === 'phone'
                      ? 'aspect-[4/5] sm:aspect-[16/10]'
                      : 'aspect-[16/10]'
                  }`}
                >
                  {currentShot.kind === 'animation' ? (
                    <AnimatedShot
                      key={currentShot.id}
                      shot={currentShot}
                      className={shotImageClass(currentShot)}
                    />
                  ) : (
                    <ThemedShot
                      key={currentShot.id}
                      shot={currentShot}
                      previewTheme={previewTheme}
                      className={shotImageClass(currentShot)}
                    />
                  )}
                </div>

                <figcaption className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs leading-relaxed text-default-600">
                  <span>{currentShot.caption}</span>
                  {activeTab === 'ai' && (
                    <Link
                      href="/ai"
                      className="inline-flex shrink-0 items-center gap-1 font-medium text-primary hover:underline"
                    >
                      <span>查看 AI 详情与额度说明</span>
                      <IconArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  )}
                </figcaption>
              </figure>
            </div>
          ) : null}
        </div>
      </section>

      {/* Compact Capability Strip */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {QUICK_HIGHLIGHTS.map(item => {
          const Icon = item.icon
          return (
            <div
              key={item.label}
              className="surface-panel flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-xs font-medium text-default-700"
            >
              <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <span>{item.label}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
