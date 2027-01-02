'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import {
  IconArrowRight,
  IconCpu,
  IconDeviceDesktop,
  IconKeyboard,
  IconMoon,
  IconPalette,
  IconPlayerPlay,
  IconSparkles,
  IconSun,
  IconWand,
} from '@tabler/icons-react'

type MainTab = 'film' | 'overview' | 'theme' | 'effects' | 'keyboard' | 'schemes' | 'ai'
type ShotTab = Exclude<MainTab, 'film' | 'overview'>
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

const ASSET_BASE = '/images/keytao-app/4.0.0'
const FILM_COVER_SRC = `${ASSET_BASE}/film-cover.webp`
const FILM_VIDEO_SRC = 'https://dl.keytao.rea.ink/media/4.0.0/keytao-4.0.mp4'
const FILM_CAPTION = '54 秒看完 4.0：13 套主题、按键特效、手写、语音、联想和在线市场。'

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
  { key: 'film', label: '视频', icon: IconPlayerPlay },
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
  '桌面端输入工作台，包含当前方案、试打区和下方方案库',
  '电脑和手机用的是同一个 App，只按屏幕大小调整排布，设置项和主题样式都可以直接按名称搜索跳转。',
)

const OVERVIEW_PHONE = stillShot(
  'phone',
  '手机端',
  390,
  844,
  '手机端输入工作台与键盘预览',
  '手机端直接预览键盘并调整设置，登录后键道6自造词可在设备间双向同步。',
  'phone',
)

const TAB_SHOTS: Record<ShotTab, readonly ShowcaseShot[]> = {
  theme: [
    animShot(
      'theme-editing',
      '编辑演示',
      760,
      512,
      '在主题编辑器中调整强调色、圆角、按键底色、切换电脑预览并设置背景图',
      '改主题时键盘和候选框就在旁边跟着变，浅色和深色分开设置。',
    ),
    stillShot(
      'editor-desktop',
      '桌面编辑器',
      1280,
      800,
      '桌面端主题编辑器，同时预览手机键盘和电脑候选框',
      '在电脑上就能改手机键盘和电脑候选框，圆角、阴影、字号都可细调；字体可以从系统已安装的字体里选，也可以在五个系统上导入 TTF、OTF、TTC、OTC、WOFF 或 WOFF2 字体文件（单个不超过 100 MB）。',
    ),
    stillShot(
      'editor-phone',
      '手机编辑器',
      390,
      844,
      '手机端主题编辑器，顶部固定显示实时预览',
      '手机端把预览固定在顶部，随时微调配色和间距，也能顺手改电脑候选框。',
      'phone',
    ),
    stillShot(
      'skin',
      '主题库',
      1280,
      800,
      '桌面端皮肤与键盘页，展示多套内置主题与双端预览',
      'App 自带 13 套主题，有素色的也有图片背景的，挑一套改成自己的后可导出分享。',
    ),
  ],
  effects: [
    animShot(
      'press-effects',
      '按键特效演示',
      720,
      444,
      '触屏键盘六组键帽特效、叠加特效与邻键特效组合演示',
      '手机键盘支持 13 种键帽特效、16 种叠加特效和 6 种邻键特效自由组合，颜色和时长都能调。',
    ),
  ],
  keyboard: [
    stillShot(
      'keyboard',
      '手机键盘',
      1170,
      669,
      '手机触屏键盘与顶部候选栏',
      '手机键盘配色、键高、数字行和工具栏都能按习惯调整。',
      'keyboard',
    ),
    stillShot(
      'candidate',
      '电脑候选框',
      1727,
      382,
      '桌面端横排候选框',
      '横排竖排都可以选',
      'candidate',
    ),
    stillShot(
      'layout-editor',
      '布局编辑器',
      1280,
      800,
      '键盘布局编辑器，选中单个按键编辑显示与滑动动作',
      '在布局编辑器里点选任意按键，可以改显示内容，以及点按、长按和四个方向滑动的动作。',
    ),
  ],
  schemes: [
    stillShot(
      'library',
      '方案库',
      1280,
      800,
      '桌面端方案库，收录拼音、双拼与键道等多种输入方案',
      '内置 Rime 和 ime-jd 两个输入引擎，全拼、双拼、键道6等方案在方案库里点一下就能下载切换。',
    ),
    animShot(
      'learning',
      '键位学习演示',
      760,
      550,
      '键位编码学习演示，逐键高亮下一步按键并提示误按键位',
      '跟着键盘学键位：按当前方案标出下一个键，按错了会告诉你该按哪个。',
    ),
    stillShot(
      'learning',
      '键位学习页',
      1280,
      800,
      '键位编码学习页面，展示句子编码与键盘提示',
      '把句子拆成词显示编码，可用内置句库、在线句库，也可以贴自己的文字来练。',
    ),
  ],
  ai: [
    animShot(
      'ai',
      '功能演示',
      720,
      428,
      'AI 联想、纠错、边输边译与润色演示',
      '支持联想、纠错、边输边译和润色，默认关闭，需要登录并有可用额度。macOS、Android 和 iOS 可以直接替换原文，Windows 和 Linux 会打开 App 的 AI 页面。',
    ),
    stillShot(
      'ai',
      'AI 页面',
      1280,
      800,
      '桌面端 AI 设置页面',
      '桌面端都有快捷键（macOS 默认 ⌃⌥A/T/P，Windows 默认 Ctrl+Alt+A/T/P，Linux 默认 Ctrl+Alt+A/Y/P），都可以在设置里修改或关闭。',
    ),
  ],
}

const QUICK_HIGHLIGHTS = [
  { icon: IconDeviceDesktop, label: '五个系统用同一个 App，设置可以导出带走' },
  { icon: IconPalette, label: '13 套主题，边改边看' },
  { icon: IconCpu, label: '拼音、双拼、键道6 等方案，点一下就能下载' },
  { icon: IconSparkles, label: 'AI 联想、纠错、翻译和润色，默认关闭' },
]

function useIsSiteDark(): boolean | null {
  const [isDark, setIsDark] = useState<boolean | null>(null)

  useEffect(() => {
    const root = document.documentElement
    const update = () => setIsDark(root.classList.contains('dark'))
    update()
    const observer = new MutationObserver(update)
    observer.observe(root, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [])

  return isDark
}

function ThemedShot({
  shot,
  previewTheme,
  isSiteDark,
  className,
  priority = false,
}: {
  shot: StillShot
  previewTheme: PreviewTheme
  isSiteDark: boolean | null
  className?: string
  priority?: boolean
}) {
  const imgProps = priority
    ? { fetchPriority: 'high' as const, decoding: 'async' as const }
    : { loading: 'lazy' as const, decoding: 'async' as const }

  if (previewTheme === 'light' || (previewTheme === 'auto' && isSiteDark === false)) {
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

  if (previewTheme === 'dark' || (previewTheme === 'auto' && isSiteDark === true)) {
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
    <picture className="flex h-full w-full items-center justify-center">
      <source srcSet={shot.darkSrc} media="(prefers-color-scheme: dark)" type="image/webp" />
      <img
        src={shot.lightSrc}
        alt={shot.alt}
        width={shot.width}
        height={shot.height}
        className={className}
        {...imgProps}
      />
    </picture>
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
  const [activeTab, setActiveTab] = useState<MainTab>('film')
  const [previewTheme, setPreviewTheme] = useState<PreviewTheme>('auto')
  const isSiteDark = useIsSiteDark()
  const [subIndices, setSubIndices] = useState<Record<ShotTab, number>>({
    theme: 0,
    effects: 0,
    keyboard: 0,
    schemes: 0,
    ai: 0,
  })

  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const videoRef = useRef<HTMLVideoElement | null>(null)

  const selectTab = useCallback((nextTab: MainTab) => {
    if (nextTab !== 'film') {
      videoRef.current?.pause()
    }
    setActiveTab(nextTab)
  }, [])

  useEffect(() => {
    if (activeTab !== 'film') return
    const video = videoRef.current
    return () => {
      video?.pause()
    }
  }, [activeTab])

  const onTabKeyDown = useCallback(
    (e: React.KeyboardEvent, idx: number) => {
      let next: number | null = null
      if (e.key === 'ArrowRight') next = (idx + 1) % MAIN_TABS.length
      else if (e.key === 'ArrowLeft') next = (idx - 1 + MAIN_TABS.length) % MAIN_TABS.length
      else if (e.key === 'Home') next = 0
      else if (e.key === 'End') next = MAIN_TABS.length - 1
      if (next !== null) {
        e.preventDefault()
        const key = MAIN_TABS[next].key
        selectTab(key)
        tabRefs.current[key]?.focus()
      }
    },
    [selectTab],
  )

  const activeShots = activeTab === 'film' || activeTab === 'overview' ? null : TAB_SHOTS[activeTab]
  const activeShotIndex = activeTab === 'film' || activeTab === 'overview' ? 0 : subIndices[activeTab]
  const currentShot = activeShots ? activeShots[activeShotIndex] : null
  const supportsThemeToggle = activeTab === 'overview' || currentShot?.kind === 'still'

  const setCurrentSubIndex = (tab: ShotTab, idx: number) => {
    setSubIndices(prev => (prev[tab] === idx ? prev : { ...prev, [tab]: idx }))
  }

  return (
    <div className="min-w-0 space-y-4">
      <link rel="preload" as="image" href={FILM_COVER_SRC} fetchPriority="high" />
      {/* Single Unified Tabbed Showcase Card */}
      <section aria-label="KeyTao 界面预览" className="surface-panel overflow-hidden rounded-2xl">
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
                    onClick={() => selectTab(tab.key)}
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
            {activeTab === 'film' ? (
              <figure className="space-y-2.5">
                <div className="flex aspect-video max-h-[420px] w-full items-center justify-center overflow-hidden rounded-xl border border-default-200/80 bg-content2/30 p-1.5 sm:p-2">
                  <video
                    ref={videoRef}
                    controls
                    playsInline
                    preload="none"
                    poster={FILM_COVER_SRC}
                    aria-label="KeyTao 输入法 4.0 介绍视频"
                    className="aspect-video h-full max-w-full rounded-lg object-contain"
                  >
                    <source src={FILM_VIDEO_SRC} type="video/mp4" />
                  </video>
                </div>
                <figcaption className="text-xs leading-relaxed text-default-600">
                  {FILM_CAPTION}
                </figcaption>
              </figure>
            ) : activeTab === 'overview' ? (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,11fr)_minmax(0,4fr)] sm:gap-3">
                <figure className="space-y-2">
                  <div className="flex aspect-[16/10] w-full items-center justify-center overflow-hidden rounded-xl border border-default-200/80 bg-content2/30 p-1.5 sm:p-2">
                    <ThemedShot
                      shot={OVERVIEW_DESKTOP}
                      previewTheme={previewTheme}
                      isSiteDark={isSiteDark}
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
                      isSiteDark={isSiteDark}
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
                        isSiteDark={isSiteDark}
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
                        <span>查看 AI 说明与额度</span>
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
