'use client'

import { useCallback, useRef, useState } from 'react'
import {
  IconAdjustmentsHorizontal,
  IconCloudUpload,
  IconCpu,
  IconDeviceDesktop,
  IconKeyboard,
  IconMoon,
  IconPalette,
  IconSun,
} from '@tabler/icons-react'

type MainTab = 'overview' | 'themes' | 'keyboard' | 'editor'
type PreviewTheme = 'auto' | 'light' | 'dark'

const MAIN_TABS: { key: MainTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { key: 'overview', label: '界面总览', icon: IconDeviceDesktop },
  { key: 'themes', label: '主题系统', icon: IconPalette },
  { key: 'keyboard', label: '键盘系统', icon: IconKeyboard },
  { key: 'editor', label: '皮肤编辑器', icon: IconAdjustmentsHorizontal },
]

const THEME_SHOTS = [
  { id: 'art-overview', label: '7 款图案总览', src: '/images/keytao-app/themes/art-overview.webp', desc: '34 款内置主题（13 纯色 + 7 艺术背景 + 14 DIY），随系统自动切换日夜配色。' },
  { id: 'tide', label: '深海潮汐', src: '/images/keytao-app/themes/tide.webp', desc: '深海潮汐 · 左侧浅色、右侧深色候选条与手机键盘实机对照。' },
  { id: 'ink', label: '雾竹青瓷', src: '/images/keytao-app/themes/ink.webp', desc: '雾竹青瓷 · 日夜双色候选框与移动端键盘配色。' },
  { id: 'dune', label: '落日朱砂', src: '/images/keytao-app/themes/dune.webp', desc: '落日朱砂 · 暖砂底色与高对比度候选高亮。' },
  { id: 'qinghua', label: '青花瓷', src: '/images/keytao-app/themes/keytao.qinghua.webp', desc: 'DIY 设计主题 · 细蓝描边搭配功能键与回车键分色（左日间 / 右夜间）。' },
  { id: 'dunhuang', label: '敦煌', src: '/images/keytao-app/themes/keytao.dunhuang.webp', desc: 'DIY 设计主题 · 砂岩渐变衬出青绿功能键与石青回车键（左日间 / 右夜间）。' },
  { id: 'sakura', label: '樱梅', src: '/images/keytao-app/themes/keytao.sakura-plum.webp', desc: 'DIY 设计主题 · 圆角键帽从日间樱粉切换至夜间梅紫。' },
  { id: 'latte', label: '奶咖键帽', src: '/images/keytao-app/themes/keytao.keycap-latte.webp', desc: 'DIY 设计主题 · 键型分色与立体偏移阴影键帽。' },
] as const

const KEYBOARD_SHOTS = [
  {
    id: 'mobile-kb',
    label: '手机原生键盘',
    lightSrc: '/images/keytao-app/keyboard-light.webp',
    darkSrc: '/images/keytao-app/keyboard-dark.webp',
    desc: '支持 26 键、九键拼音、三拼、音形助记与长按/滑行手势定制，键盘内直开剪贴板、表情与换肤。',
  },
  {
    id: 'desktop-wb',
    label: '桌面工作台',
    lightSrc: '/images/keytao-app/desktop-light.webp',
    darkSrc: '/images/keytao-app/desktop-dark.webp',
    desc: '内置键道6、星猫键道、小鹤双拼与 Easy English，工作台内一键部署、试打与云端同步词库。',
  },
  {
    id: 'candidate',
    label: '桌面悬浮候选条',
    lightSrc: '/images/keytao-app/candidate-light.webp',
    darkSrc: '/images/keytao-app/candidate-dark.webp',
    desc: '横排 / 竖排自由切换，右键候选词即可置顶、隐藏、修改或插入新词，支持 Ctrl+Shift+E 快捷编辑。',
  },
  {
    id: 'mobile-wb',
    label: '移动端工作台',
    lightSrc: '/images/keytao-app/phone-light.webp',
    darkSrc: '/images/keytao-app/phone-dark.webp',
    desc: '手机端独立管理方案库、皮肤与词库，支持 iOS 单手/横屏分离键盘与 Android 悬浮键盘。',
  },
] as const

const EDITOR_SHOTS = [
  {
    id: 'editor-mobile',
    label: '手机键盘编辑',
    src: '/images/keytao-app/themes/editor-mobile.webp',
    desc: '导入自有照片背景（PNG/JPEG/WebP），独立调节键盘与候选栏透明度、按键圆角与字号并实时预览。',
  },
  {
    id: 'editor-desktop',
    label: 'PC 候选编辑',
    src: '/images/keytao-app/themes/editor-desktop.webp',
    desc: '精细调整桌面候选框强调色、横/竖排方向、注释位置、分隔线颜色与不透明度。',
  },
] as const

const QUICK_HIGHLIGHTS = [
  { icon: IconCpu, label: 'Rime + ime-jd 双引擎' },
  { icon: IconPalette, label: '34 款内置主题 + 照片背景' },
  { icon: IconKeyboard, label: '26 键 / 九键 / 三拼 / 候选右键编辑' },
  { icon: IconCloudUpload, label: '多端词库同步 · 语法模型与水杉重排' },
]

function ThemedShot({
  lightSrc,
  darkSrc,
  alt,
  previewTheme,
  className,
  priority = false,
}: {
  lightSrc: string
  darkSrc: string
  alt: string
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
      <img src={lightSrc} alt={alt} className={className} {...imgProps} />
    )
  }

  if (previewTheme === 'dark') {
    return (
      /* eslint-disable-next-line @next/next/no-img-element */
      <img src={darkSrc} alt={alt} className={className} {...imgProps} />
    )
  }

  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={lightSrc} alt={alt} className={`block dark:hidden ${className ?? ''}`} {...imgProps} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={darkSrc} alt={alt} className={`hidden dark:block ${className ?? ''}`} {...imgProps} />
    </>
  )
}

export function InstallShowcase() {
  const [activeTab, setActiveTab] = useState<MainTab>('overview')
  const [previewTheme, setPreviewTheme] = useState<PreviewTheme>('auto')
  const [themeIndex, setThemeIndex] = useState(0)
  const [keyboardIndex, setKeyboardIndex] = useState(0)
  const [editorIndex, setEditorIndex] = useState(0)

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

  const currentThemeShot = THEME_SHOTS[themeIndex]
  const currentKeyboardShot = KEYBOARD_SHOTS[keyboardIndex]
  const currentEditorShot = EDITOR_SHOTS[editorIndex]
  const supportsThemeToggle = activeTab === 'overview' || activeTab === 'keyboard'

  return (
    <div className="min-w-0 space-y-4">
      {/* Single Unified Tabbed Showcase Card */}
      <section aria-label="KeyTao 输入法实机展示" className="surface-panel overflow-hidden rounded-2xl">
        {/* Top Tab Bar + Optional Light/Dark Switch */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-default-200/80 bg-content2/45 px-3 py-2.5 sm:px-4">
          <div
            role="tablist"
            aria-label="KeyTao 功能截图切换"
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
                  tabIndex={selected ? 0 : -1}
                  onKeyDown={e => onTabKeyDown(e, idx)}
                  onClick={() => setActiveTab(tab.key)}
                  className={`relative inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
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
              aria-label="截图浅深色切换"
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
          role="tabpanel"
          aria-labelledby={`install-tab-${activeTab}`}
          className="space-y-3 p-4 sm:p-5"
        >
          {/* TAB 1: OVERVIEW */}
          {activeTab === 'overview' && (
            <figure className="space-y-2.5">
              <div className="flex items-center justify-center overflow-hidden rounded-xl border border-default-200/80 bg-content2/30">
                <ThemedShot
                  lightSrc="/images/keytao-app/showcase-light.jpg"
                  darkSrc="/images/keytao-app/showcase-dark.jpg"
                  alt="KeyTao 2.0 桌面工作台、候选条右键编辑菜单与移动端原生键盘实机截图"
                  previewTheme={previewTheme}
                  priority
                  className="max-h-[430px] w-full object-contain"
                />
              </div>
              <figcaption className="text-xs leading-relaxed text-default-600">
                全平台统一视觉与体验：桌面端支持方案库切换与候选词右键编辑，移动端内置原生 26 键 / 九键 / 三拼键盘与实时预览。
              </figcaption>
            </figure>
          )}

          {/* TAB 2: THEMES */}
          {activeTab === 'themes' && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {THEME_SHOTS.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setThemeIndex(idx)}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                      themeIndex === idx
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-default-200 bg-background text-default-700 hover:border-default-400'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <figure className="space-y-2.5">
                <div className="flex min-h-[260px] items-center justify-center overflow-hidden rounded-xl border border-default-200/80 bg-content2/30 p-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={currentThemeShot.src}
                    alt={currentThemeShot.desc}
                    loading="lazy"
                    decoding="async"
                    className="max-h-[380px] w-full rounded-lg object-contain"
                  />
                </div>
                <figcaption className="text-xs leading-relaxed text-default-600">
                  {currentThemeShot.desc}
                </figcaption>
              </figure>
            </div>
          )}

          {/* TAB 3: KEYBOARD & WORKBENCH */}
          {activeTab === 'keyboard' && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {KEYBOARD_SHOTS.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setKeyboardIndex(idx)}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                      keyboardIndex === idx
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-default-200 bg-background text-default-700 hover:border-default-400'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <figure className="space-y-2.5">
                <div className="flex min-h-[260px] items-center justify-center overflow-hidden rounded-xl border border-default-200/80 bg-content2/30 p-3">
                  <ThemedShot
                    lightSrc={currentKeyboardShot.lightSrc}
                    darkSrc={currentKeyboardShot.darkSrc}
                    alt={currentKeyboardShot.desc}
                    previewTheme={previewTheme}
                    className="max-h-[380px] w-auto max-w-full rounded-lg border border-default-200/70 object-contain"
                  />
                </div>
                <figcaption className="text-xs leading-relaxed text-default-600">
                  {currentKeyboardShot.desc}
                </figcaption>
              </figure>
            </div>
          )}

          {/* TAB 4: SKIN EDITOR */}
          {activeTab === 'editor' && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {EDITOR_SHOTS.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setEditorIndex(idx)}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                      editorIndex === idx
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-default-200 bg-background text-default-700 hover:border-default-400'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <figure className="space-y-2.5">
                <div className="flex min-h-[260px] items-center justify-center overflow-hidden rounded-xl border border-default-200/80 bg-content2/30 p-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={currentEditorShot.src}
                    alt={currentEditorShot.desc}
                    loading="lazy"
                    decoding="async"
                    className="max-h-[380px] w-full rounded-lg object-contain"
                  />
                </div>
                <figcaption className="text-xs leading-relaxed text-default-600">
                  {currentEditorShot.desc}
                </figcaption>
              </figure>
            </div>
          )}
        </div>
      </section>

      {/* Compact 1-row Capability Strip */}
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
