'use client'

import { useCallback, useRef, useState, type ReactNode } from 'react'
import {
  IconBolt,
  IconCheck,
  IconClipboard,
  IconCloud,
  IconCopy,
  IconCursorText,
  IconDeviceDesktop,
  IconDeviceMobile,
  IconKeyboard,
  IconKeyboardHide,
  IconLanguage,
  IconLayoutGrid,
  IconLayoutSidebar,
  IconMoodSmile,
  IconPencil,
  IconRotateClockwise,
  IconShieldCheck,
  IconSparkles,
  IconWifi,
  IconX,
} from '@tabler/icons-react'

type PcScene = 'live' | 'panel' | 'predict'
type MobileScene = 'live' | 'panel' | 'cloud'
type PolishStyleKey = 'natural' | 'formal' | 'concise' | 'friendly'
type LangKey = 'en' | 'ja' | 'ko' | 'fr'

const POLISH_STYLES: { key: PolishStyleKey; label: string }[] = [
  { key: 'natural', label: '自然' },
  { key: 'formal', label: '正式' },
  { key: 'concise', label: '精简' },
  { key: 'friendly', label: '友好' },
]

const TRANSLATE_LANGS: { key: LangKey; label: string; short: string }[] = [
  { key: 'en', label: '英语 EN', short: 'EN' },
  { key: 'ja', label: '日语 JA', short: '日语' },
  { key: 'ko', label: '韩语 KO', short: '韩语' },
  { key: 'fr', label: '法语 FR', short: '法语' },
]

const PC_LIVE_TRANSLATIONS: Record<LangKey, string> = {
  en: "Tomorrow's review meeting is moved to 3:00 PM. Please check the doc in advance.",
  ja: '明日のレビュー会議は午後3時に変更されました。事前に資料をご確認ください。',
  ko: '내일 리뷰 회의가 오후 3시로 변경되었습니다. 문서를 미리 확인해 주세요.',
  fr: 'La réunion de revue de demain est déplacée à 15h00. Merci de consulter le document en avance.',
}

const PC_LIVE_POLISHES: Record<PolishStyleKey, string> = {
  natural: '明天的评审会改到下午三点了，大家有空提前看一下文档。',
  formal: '明日评审会议时间调整至下午三点，烦请各位提前审阅相关文档。',
  concise: '评审会改至明午 3 点，请提前阅档。',
  friendly: '明天评审会调到下午三点啦，大家方便的话提前看下文档哈～',
}

const PC_PANEL_SOURCE = '这个需求我今天可能搞不完，接口联调卡住了，得明天上午才能给你'
const PC_PANEL_POLISH: Record<PolishStyleKey, string> = {
  natural: '这个需求今天可能来不及完成，接口联调遇到一点阻塞，明天上午同步给您。',
  formal: '该需求因接口联调存在阻塞，今日暂无法按期交付，预计将于明日上午提交，敬请谅解。',
  concise: '接口联调阻塞，需求顺延至明早交付。',
  friendly: '不好意思呀，这个需求接口联调卡了一下今天可能完不成，我明天一早第一时间发你～',
}
const PC_PANEL_TRANSLATE: Record<LangKey, string> = {
  en: "I might not finish this task today since the API integration is blocked. I'll send it over tomorrow morning.",
  ja: 'API連携が詰まっているため、この要件は今日中に終わらない可能性があります。明日の午前中にお渡しします。',
  ko: 'API 연동 이슈로 오늘 안에 완료하기 어려울 것 같습니다. 내일 오전에 전달드리겠습니다.',
  fr: "Je risque de ne pas terminer cette tâche aujourd'hui à cause d'un blocage d'intégration API. Je vous l'enverrai demain matin.",
}

const MOBILE_LIVE_TRANSLATIONS: Record<LangKey, string> = {
  en: 'Let us sync on the launch checklist at 3 PM tomorrow.',
  ja: '明日午後3時にリリースチェックリストをすり合わせましょう。',
  ko: '내일 오후 3시에 출시 체크리스트를 함께 확인하죠.',
  fr: 'Synchronisons-nous demain à 15h sur la checklist de lancement.',
}

const MOBILE_PANEL_SOURCE = '麻烦尽快帮我看下这个报价单有没有问题'
const MOBILE_PANEL_POLISH: Record<PolishStyleKey, string> = {
  natural: '麻烦您有空帮我核对一下这份报价单，看看有没有需要调整的地方。',
  formal: '烦请您尽快审阅此份报价单并确认相关条款，感谢协助。',
  concise: '请尽快确认这份报价单。',
  friendly: '麻烦方便时帮我看看这份报价单呀，有问题随时告诉我，谢谢啦～',
}
const MOBILE_PANEL_TRANSLATE: Record<LangKey, string> = {
  en: 'Could you please review this quotation and let me know if anything looks off?',
  ja: 'こちらの見積書に問題がないか、お手数ですが早めにご確認いただけますか？',
  ko: '이 견적서에 문제가 없는지 가능하면 빠르게 확인 부탁드립니다.',
  fr: 'Pourriez-vous vérifier ce devis dès que possible et me dire si tout est bon ?',
}

const QWERTY_ROWS = [
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
  ['z', 'x', 'c', 'v', 'b', 'n', 'm'],
]

export function KeytaoSparkleIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 2.4c.5 4.2 1.8 5.5 6 6-4.2.5-5.5 1.8-6 6-.5-4.2-1.8-5.5-6-6 4.2-.5 5.5-1.8 6-6Z" />
      <path d="M18.6 14.2c.25 1.7.85 2.3 2.55 2.55-1.7.25-2.3.85-2.55 2.55-.25-1.7-.85-2.3-2.55-2.55 1.7-.25 2.3-.85 2.55-2.55Z" opacity="0.85" />
      <path d="M6.2 15.8c.18 1.25.62 1.7 1.88 1.88-1.26.18-1.7.62-1.88 1.88-.18-1.26-.62-1.7-1.88-1.88 1.26-.18 1.7-.62 1.88-1.88Z" opacity="0.65" />
    </svg>
  )
}

function useTablistKeyboard<T extends string>(items: readonly T[], active: T, setActive: (next: T) => void) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({})
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent, index: number) => {
      let nextIndex: number | null = null
      if (e.key === 'ArrowRight') nextIndex = (index + 1) % items.length
      else if (e.key === 'ArrowLeft') nextIndex = (index - 1 + items.length) % items.length
      else if (e.key === 'Home') nextIndex = 0
      else if (e.key === 'End') nextIndex = items.length - 1
      if (nextIndex !== null) {
        e.preventDefault()
        const targetKey = items[nextIndex]
        setActive(targetKey)
        refs.current[targetKey]?.focus()
      }
    },
    [items, setActive],
  )
  return { refs, onKeyDown, active }
}

const PC_TABS: { key: PcScene; label: string; badge: string }[] = [
  { key: 'predict', label: '联想与纠错', badge: 'Tab' },
  { key: 'live', label: '边输边译/润色', badge: '⌃⌥T · ⌃⌥P' },
  { key: 'panel', label: '润色翻译面板', badge: '⌃⌥A' },
]

const MOBILE_TABS: { key: MobileScene; label: string; badge: string }[] = [
  { key: 'cloud', label: '联想与纠错', badge: '轻点上屏' },
  { key: 'live', label: '边打边译', badge: '输入即译' },
  { key: 'panel', label: '润色翻译面板', badge: '4风格·8语种' },
]

export function AiDeviceShowcase() {
  // PC interactive states
  const [pcScene, setPcScene] = useState<PcScene>('predict')
  const [pcLiveMode, setPcLiveMode] = useState<'translate' | 'polish'>('translate')
  const [pcLiveLang, setPcLiveLang] = useState<LangKey>('en')
  const [pcLiveStyle, setPcLiveStyle] = useState<PolishStyleKey>('formal')
  const [pcLiveApplied, setPcLiveApplied] = useState(false)

  const [pcPanelMode, setPcPanelMode] = useState<'polish' | 'translate'>('polish')
  const [pcPanelStyle, setPcPanelStyle] = useState<PolishStyleKey>('formal')
  const [pcPanelLang, setPcPanelLang] = useState<LangKey>('en')
  const [pcPanelApplied, setPcPanelApplied] = useState(false)
  const [pcPanelCopied, setPcPanelCopied] = useState(false)

  const [pcPredictMode, setPcPredictMode] = useState<'predict' | 'correction' | 'preedit'>('predict')
  const [pcPredictApplied, setPcPredictApplied] = useState(false)

  // Mobile interactive states
  const [mobileScene, setMobileScene] = useState<MobileScene>('cloud')
  const [mobileLiveLang, setMobileLiveLang] = useState<LangKey>('en')
  const [mobileLiveApplied, setMobileLiveApplied] = useState(false)

  const [mobilePanelMode, setMobilePanelMode] = useState<'polish' | 'translate'>('polish')
  const [mobilePanelStyle, setMobilePanelStyle] = useState<PolishStyleKey>('formal')
  const [mobilePanelLang, setMobilePanelLang] = useState<LangKey>('en')
  const [mobilePanelApplied, setMobilePanelApplied] = useState(false)

  const [mobileCloudMode, setMobileCloudMode] = useState<'predict' | 'correction'>('predict')
  const [mobileCloudApplied, setMobileCloudApplied] = useState(false)

  const pcTabNav = useTablistKeyboard(
    PC_TABS.map(t => t.key),
    pcScene,
    next => {
      setPcScene(next)
      setPcLiveApplied(false)
      setPcPanelApplied(false)
      setPcPredictApplied(false)
    },
  )

  const mobileTabNav = useTablistKeyboard(
    MOBILE_TABS.map(t => t.key),
    mobileScene,
    next => {
      setMobileScene(next)
      setMobileLiveApplied(false)
      setMobilePanelApplied(false)
      setMobileCloudApplied(false)
    },
  )

  const pcLiveResult = pcLiveMode === 'translate'
    ? PC_LIVE_TRANSLATIONS[pcLiveLang]
    : PC_LIVE_POLISHES[pcLiveStyle]

  const pcPanelResult = pcPanelMode === 'polish'
    ? PC_PANEL_POLISH[pcPanelStyle]
    : PC_PANEL_TRANSLATE[pcPanelLang]

  const mobilePanelResult = mobilePanelMode === 'polish'
    ? MOBILE_PANEL_POLISH[mobilePanelStyle]
    : MOBILE_PANEL_TRANSLATE[mobilePanelLang]

  return (
    <div className="space-y-8">
      {/* ================================================================
          SECTION 1: COMPLETE PC DESKTOP SHOWCASE
         ================================================================ */}
      <section
        id="pc-showcase"
        aria-labelledby="pc-showcase-heading"
        className="surface-panel overflow-hidden rounded-2xl"
      >
        <div className="flex flex-col gap-3 border-b border-default-200/80 bg-content2/45 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/12 text-primary">
              <IconDeviceDesktop className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2 id="pc-showcase-heading" className="text-base font-semibold text-foreground">
                PC 桌面端完整界面示例
              </h2>
              <p className="text-xs text-default-500">
                macOS / Windows / Linux · 悬浮于光标旁，点击即可交互体验
              </p>
            </div>
          </div>

          <div
            role="tablist"
            aria-label="PC 端 AI 场景切换"
            className="flex items-center gap-1 overflow-x-auto pb-0.5 sm:pb-0"
          >
            {PC_TABS.map((tab, index) => {
              const selected = pcScene === tab.key
              return (
                <button
                  key={tab.key}
                  ref={el => { pcTabNav.refs.current[tab.key] = el }}
                  id={`pc-tab-${tab.key}`}
                  role="tab"
                  type="button"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onKeyDown={e => pcTabNav.onKeyDown(e, index)}
                  onClick={() => {
                    setPcScene(tab.key)
                    setPcLiveApplied(false)
                    setPcPanelApplied(false)
                    setPcPredictApplied(false)
                  }}
                  className={`relative shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                    selected
                      ? 'bg-primary/12 text-primary'
                      : 'text-default-600 hover:bg-content2 hover:text-foreground'
                  }`}
                >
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
        </div>

        {/* Full Desktop Window Canvas */}
        <div
          role="tabpanel"
          aria-labelledby={`pc-tab-${pcScene}`}
          className="bg-gradient-to-b from-content2/55 via-background/80 to-content2/35 p-4 sm:p-6"
        >
          <div className="overflow-hidden rounded-xl border border-default-200/90 bg-content1 shadow-[0_18px_46px_-18px_hsl(var(--shadow-color)/0.28)]">
            {/* macOS / Desktop Window Top Chrome */}
            <div className="flex items-center justify-between gap-2 border-b border-default-200/80 bg-content2/70 px-3.5 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-danger/70" aria-hidden="true" />
                <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-warning/75" aria-hidden="true" />
                <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-success/75" aria-hidden="true" />
                <span className="ml-1.5 truncate text-xs font-medium text-default-600">
                  {pcScene === 'live'
                    ? '团队沟通 · #product-sync'
                    : pcScene === 'panel'
                      ? '项目周报与沟通草稿 · Notes'
                      : '文档编辑 · API 接口设计说明.md'}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-default-500">
                <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-default-200 bg-background/90 px-2 py-0.5 font-medium text-foreground">
                  <KeytaoSparkleIcon className="h-3 w-3 shrink-0 text-primary" />
                  KeyTao · 键道6
                </span>
              </div>
            </div>

            {/* Desktop Workspace Body: Left Mini Sidebar + Main Editor Surface */}
            <div className="grid grid-cols-1 md:grid-cols-[172px_minmax(0,1fr)]">
              {/* App Sidebar */}
              <div className="hidden border-r border-default-200/70 bg-content2/30 p-3 text-xs md:block">
                <div className="mb-2 px-2 text-[10px] font-semibold tracking-wider text-default-400">
                  工作区
                </div>
                <ul className="space-y-1 text-default-600">
                  <li className="rounded-md bg-primary/10 px-2 py-1.5 font-medium text-primary">
                    {pcScene === 'live' ? '# product-sync' : pcScene === 'panel' ? '本周项目进度' : 'API 设计说明'}
                  </li>
                  <li className="rounded-md px-2 py-1.5 text-default-500">
                    {pcScene === 'live' ? '# design-review' : pcScene === 'panel' ? '客户邮件回复' : '发布清单 v2.4'}
                  </li>
                  <li className="rounded-md px-2 py-1.5 text-default-500">
                    {pcScene === 'live' ? 'Alex Chen (EN)' : pcScene === 'panel' ? '发版公告草稿' : '快捷键速查'}
                  </li>
                </ul>
                <div className="mt-6 rounded-lg border border-default-200/70 bg-background/70 p-2.5 text-[11px] leading-relaxed text-default-500">
                  <div className="mb-1 flex items-center gap-1 font-semibold text-foreground">
                    <IconKeyboard className="h-3.5 w-3.5 text-primary" />
                    当前快捷键
                  </div>
                  {pcScene === 'live' && (
                    <div className="space-y-1 font-mono text-[10.5px]">
                      <div><kbd className="rounded bg-content2 px-1 py-0.5 text-foreground">⌃⌥T</kbd> 边输边译</div>
                      <div><kbd className="rounded bg-content2 px-1 py-0.5 text-foreground">⌃⌥P</kbd> 边输边润色</div>
                      <div><kbd className="rounded bg-content2 px-1 py-0.5 text-foreground">⌃⌥↩</kbd> 一键替换</div>
                    </div>
                  )}
                  {pcScene === 'panel' && (
                    <div className="space-y-1 font-mono text-[10.5px]">
                      <div><kbd className="rounded bg-content2 px-1 py-0.5 text-foreground">⌃⌥A</kbd> 呼出浮窗</div>
                      <div><kbd className="rounded bg-content2 px-1 py-0.5 text-foreground">Esc</kbd> 关闭面板</div>
                    </div>
                  )}
                  {pcScene === 'predict' && (
                    <div className="space-y-1 font-mono text-[10.5px]">
                      <div><kbd className="rounded bg-content2 px-1 py-0.5 text-foreground">Tab</kbd> 上屏/纠错</div>
                      <div><kbd className="rounded bg-content2 px-1 py-0.5 text-foreground">1-8</kbd> 选择候选</div>
                    </div>
                  )}
                </div>
              </div>

              {/* Main Editor / Chat Area with Authentic Floating KeyTao Overlays */}
              <div className="relative flex min-h-[340px] flex-col justify-between p-4 sm:p-5">
                {/* === PC SCENE 1: LIVE TRANSLATE & LIVE POLISH BAR === */}
                {pcScene === 'live' && (
                  <>
                    <div className="space-y-3 text-xs">
                      <div className="flex items-start gap-2.5">
                        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-default-200 font-semibold text-default-700">
                          AC
                        </div>
                        <div className="rounded-xl rounded-tl-sm border border-default-200/80 bg-content2/55 px-3 py-2 text-default-700">
                          <div className="mb-0.5 text-[11px] font-semibold text-foreground">Alex Chen</div>
                          Hey team, are we still meeting at 2 PM tomorrow for the spec review?
                        </div>
                      </div>
                      <div className="flex items-center justify-end gap-1.5">
                        <span className="text-[11px] text-default-400">切换实时模式体验：</span>
                        <button
                          type="button"
                          onClick={() => { setPcLiveMode('translate'); setPcLiveApplied(false) }}
                          className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                            pcLiveMode === 'translate'
                              ? 'bg-primary text-primary-foreground'
                              : 'bg-content2 text-default-600 hover:text-foreground'
                          }`}
                        >
                          ⚡ 边输边译
                        </button>
                        <button
                          type="button"
                          onClick={() => { setPcLiveMode('polish'); setPcLiveApplied(false) }}
                          className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                            pcLiveMode === 'polish'
                              ? 'bg-primary text-primary-foreground'
                              : 'bg-content2 text-default-600 hover:text-foreground'
                          }`}
                        >
                          ✨ 边输边润色
                        </button>
                      </div>
                    </div>

                    {/* Floating AiLiveBar right above the composer */}
                    <div className="mt-4 space-y-2.5">
                      <div className="rounded-xl border border-primary/35 bg-content1/95 p-2.5 shadow-[0_12px_30px_-10px_hsl(var(--shadow-color)/0.32)] backdrop-blur-md">
                        <div className="flex flex-wrap items-center gap-2">
                          {/* Mode selector pill matching AiLiveBar */}
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-primary/12 px-2 py-1 text-xs font-semibold text-primary">
                            {pcLiveMode === 'translate'
                              ? `⚡ 译→${TRANSLATE_LANGS.find(l => l.key === pcLiveLang)?.short ?? 'EN'} ▾`
                              : `✨ 润色·${POLISH_STYLES.find(s => s.key === pcLiveStyle)?.label ?? '正式'} ▾`}
                          </span>

                          {/* Sub-options right inline so user can test switching */}
                          <div className="flex flex-wrap items-center gap-1">
                            {pcLiveMode === 'translate'
                              ? TRANSLATE_LANGS.map(l => (
                                  <button
                                    key={l.key}
                                    type="button"
                                    onClick={() => { setPcLiveLang(l.key); setPcLiveApplied(false) }}
                                    className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                                      pcLiveLang === l.key
                                        ? 'bg-foreground text-background'
                                        : 'bg-content2 text-default-600 hover:text-foreground'
                                    }`}
                                  >
                                    {l.short}
                                  </button>
                                ))
                              : POLISH_STYLES.map(s => (
                                  <button
                                    key={s.key}
                                    type="button"
                                    onClick={() => { setPcLiveStyle(s.key); setPcLiveApplied(false) }}
                                    className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                                      pcLiveStyle === s.key
                                        ? 'bg-foreground text-background'
                                        : 'bg-content2 text-default-600 hover:text-foreground'
                                    }`}
                                  >
                                    {s.label}
                                  </button>
                                ))}
                          </div>
                        </div>

                        <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <p className="text-[13px] font-medium leading-snug text-foreground">
                            {pcLiveApplied
                              ? `已替换 · 继续输入下一句将自动${pcLiveMode === 'translate' ? '翻译' : '建议润色'}`
                              : pcLiveResult}
                          </p>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {pcLiveApplied ? (
                              <button
                                type="button"
                                onClick={() => setPcLiveApplied(false)}
                                className="inline-flex items-center gap-1 rounded-lg border border-default-200 bg-content2 px-2.5 py-1 text-xs font-medium text-default-700 hover:text-foreground"
                              >
                                <IconRotateClockwise className="h-3.5 w-3.5" />
                                还原演示
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setPcLiveApplied(true)}
                                className="inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground shadow-sm transition-transform hover:opacity-95 active:scale-[0.98]"
                              >
                                替换 ⌃⌥↩
                              </button>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Composer input box */}
                      <div className="rounded-xl border border-default-200 bg-background p-3">
                        <div className="flex items-center justify-between gap-2 text-sm text-foreground">
                          <span className={pcLiveApplied ? 'rounded bg-success/12 px-1.5 py-0.5 font-medium text-success-700 dark:text-success' : ''}>
                            {pcLiveApplied
                              ? pcLiveResult
                              : '明天的评审会改到下午三点，麻烦大家提前看下文档'}
                            <span className="ml-0.5 inline-block h-4 w-0.5 animate-pulse bg-primary align-middle motion-reduce:animate-none" />
                          </span>
                          {pcLiveApplied && (
                            <span className="shrink-0 rounded-md bg-success/15 px-2 py-0.5 text-[11px] font-semibold text-success">
                              已原地替换
                            </span>
                          )}
                        </div>
                        <div className="mt-2 flex items-center justify-between border-t border-default-100 pt-2 text-[11px] text-default-400">
                          <span>打中文停顿 0.5 秒自动出建议，无需切翻译软件</span>
                          <span className="font-mono">Enter 发送</span>
                        </div>
                      </div>
                    </div>
                  </>
                )}

                {/* === PC SCENE 2: FULL AI POLISH & TRANSLATE PANEL === */}
                {pcScene === 'panel' && (
                  <div className="flex flex-col gap-3">
                    {/* Host editor line showing selected text */}
                    <div className="rounded-lg border border-default-200/80 bg-background/70 px-3 py-2 text-xs text-default-600">
                      <span className="text-default-400">选中文本：</span>
                      <span
                        className={
                          pcPanelApplied
                            ? 'rounded bg-success/15 px-1 py-0.5 font-medium text-success-700 dark:text-success'
                            : 'rounded bg-primary/18 px-1 py-0.5 text-foreground'
                        }
                      >
                        {pcPanelApplied ? pcPanelResult : PC_PANEL_SOURCE}
                      </span>
                      {pcPanelApplied && (
                        <button
                          type="button"
                          onClick={() => setPcPanelApplied(false)}
                          className="ml-2 text-[11px] font-medium text-primary hover:underline"
                        >
                          恢复原文
                        </button>
                      )}
                    </div>

                    {/* Authentic Floating AiAssistantPanel */}
                    <div className="mx-auto w-full max-w-[460px] rounded-2xl border border-primary/30 bg-content1 p-4 shadow-[0_18px_42px_-12px_hsl(var(--shadow-color)/0.36)]">
                      {/* Panel Header */}
                      <div className="flex items-center justify-between gap-2 pb-3">
                        <div className="flex items-center gap-1.5">
                          <KeytaoSparkleIcon className="h-4 w-4 text-primary" />
                          <span className="text-sm font-semibold text-foreground">AI 润色与翻译</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setPcScene('live')
                              setPcLiveMode(pcPanelMode === 'translate' ? 'translate' : 'polish')
                            }}
                            className="rounded-md border border-default-200 bg-content2/80 px-2 py-1 text-[11px] font-medium text-default-700 hover:border-primary/40 hover:text-primary"
                          >
                            {pcPanelMode === 'translate' ? '⚡ 切至边输边译' : '✨ 切至边输边润色'}
                          </button>
                        </div>
                      </div>

                      {/* Segmented Mode + Style / Language Row */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
                        <div className="inline-flex rounded-lg border border-default-200 bg-background p-0.5 text-xs">
                          <button
                            type="button"
                            onClick={() => { setPcPanelMode('polish'); setPcPanelApplied(false) }}
                            className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                              pcPanelMode === 'polish'
                                ? 'bg-primary text-primary-foreground'
                                : 'text-default-600 hover:text-foreground'
                            }`}
                          >
                            润色
                          </button>
                          <button
                            type="button"
                            onClick={() => { setPcPanelMode('translate'); setPcPanelApplied(false) }}
                            className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                              pcPanelMode === 'translate'
                                ? 'bg-primary text-primary-foreground'
                                : 'text-default-600 hover:text-foreground'
                            }`}
                          >
                            翻译
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-1">
                          {pcPanelMode === 'polish'
                            ? POLISH_STYLES.map(s => (
                                <button
                                  key={s.key}
                                  type="button"
                                  onClick={() => { setPcPanelStyle(s.key); setPcPanelApplied(false) }}
                                  className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                                    pcPanelStyle === s.key
                                      ? 'border-primary/40 bg-primary/12 text-primary'
                                      : 'border-default-200 bg-background text-default-600 hover:text-foreground'
                                  }`}
                                >
                                  {s.label}
                                </button>
                              ))
                            : TRANSLATE_LANGS.map(l => (
                                <button
                                  key={l.key}
                                  type="button"
                                  onClick={() => { setPcPanelLang(l.key); setPcPanelApplied(false) }}
                                  className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                                    pcPanelLang === l.key
                                      ? 'border-primary/40 bg-primary/12 text-primary'
                                      : 'border-default-200 bg-background text-default-600 hover:text-foreground'
                                  }`}
                                >
                                  {l.short}
                                </button>
                              ))}
                        </div>
                      </div>

                      {/* Source & Result boxes */}
                      <div className="space-y-2">
                        <div className="rounded-lg border border-default-200/80 bg-background/70 px-3 py-2 text-xs text-default-500">
                          <div className="mb-0.5 text-[10px] font-medium text-default-400">原文（自动识别：中文）</div>
                          {PC_PANEL_SOURCE}
                        </div>
                        <div className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-2.5 text-[13px] font-medium leading-relaxed text-foreground">
                          <div className="mb-0.5 flex items-center justify-between text-[10px] font-semibold text-primary">
                            <span>
                              {pcPanelMode === 'polish'
                                ? `润色结果 · ${POLISH_STYLES.find(s => s.key === pcPanelStyle)?.label}风格`
                                : `译文 · ${TRANSLATE_LANGS.find(l => l.key === pcPanelLang)?.label}`}
                            </span>
                            <span>支持 8 国语言互译</span>
                          </div>
                          {pcPanelResult}
                        </div>
                      </div>

                      {/* Action Row */}
                      <div className="mt-3 flex flex-wrap items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setPcPanelCopied(true)
                            setTimeout(() => setPcPanelCopied(false), 1500)
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-default-200 bg-background px-2.5 py-1.5 text-xs font-medium text-default-700 hover:bg-content2"
                        >
                          {pcPanelCopied ? <IconCheck className="h-3.5 w-3.5 text-success" /> : <IconCopy className="h-3.5 w-3.5" />}
                          {pcPanelCopied ? '已复制' : '复制'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setPcPanelApplied(true)}
                          className="rounded-lg border border-default-200 bg-background px-2.5 py-1.5 text-xs font-medium text-default-700 hover:bg-content2"
                        >
                          插入
                        </button>
                        <button
                          type="button"
                          onClick={() => setPcPanelApplied(true)}
                          className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground shadow-sm hover:opacity-95 active:scale-[0.98]"
                        >
                          替换原文
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* === PC SCENE 3: CLOUD PREDICT + IN-PLACE TYPO & PREEDIT CORRECTION === */}
                {pcScene === 'predict' && (
                  <div className="flex flex-1 flex-col justify-between gap-4">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          ['predict', '上下文整句联想'],
                          ['correction', '同音错字原地修复'],
                          ['preedit', '预编辑英文拼写纠偏'],
                        ] as const
                      ).map(([modeKey, label]) => (
                        <button
                          key={modeKey}
                          type="button"
                          onClick={() => { setPcPredictMode(modeKey); setPcPredictApplied(false) }}
                          className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                            pcPredictMode === modeKey
                              ? 'bg-primary text-primary-foreground'
                              : 'bg-content2 text-default-600 hover:text-foreground'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <div className="space-y-3 py-3">
                      {/* Floating Cloud Capsule above the editor line */}
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="inline-flex max-w-full flex-wrap items-center gap-2 rounded-full border border-primary/35 bg-content1 px-3 py-1.5 shadow-[0_10px_28px_-10px_hsl(var(--shadow-color)/0.3)]">
                          <KeytaoSparkleIcon className="h-4 w-4 shrink-0 text-primary" />
                          <kbd className="rounded border border-default-200 bg-content2 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-default-600">
                            Tab
                          </kbd>
                          <span className="h-3.5 w-px bg-default-200" aria-hidden="true" />
                          {pcPredictMode === 'correction' && (
                            <span className="inline-flex items-center gap-1.5 rounded-md bg-primary/12 px-2 py-0.5 text-xs">
                              <span className="text-danger line-through">格试</span>
                              <span className="text-default-400">→</span>
                              <span className="font-semibold text-primary">格式</span>
                            </span>
                          )}
                          {pcPredictMode === 'preedit' && (
                            <span className="inline-flex items-center gap-1.5 rounded-md bg-primary/12 px-2 py-0.5 font-mono text-xs">
                              <span className="text-danger line-through">Documetn</span>
                              <span className="text-default-400">→</span>
                              <span className="font-semibold text-primary">Document</span>
                            </span>
                          )}
                          {pcPredictMode === 'predict' && (
                            <div className="flex flex-wrap items-center gap-1.5 text-xs">
                              <span className="rounded-md bg-primary/12 px-2 py-0.5 font-semibold text-primary">1 郊外露营</span>
                              <span className="rounded-md bg-content2 px-2 py-0.5 text-default-700">2 附近公园逛逛</span>
                              <span className="rounded-md bg-content2 px-2 py-0.5 text-default-700">3 吃顿好的</span>
                            </div>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => setPcPredictApplied(v => !v)}
                          className="rounded-lg bg-primary px-2.5 py-1.5 text-xs font-semibold text-primary-foreground shadow-sm hover:opacity-95 active:scale-[0.98]"
                        >
                          {pcPredictApplied ? '还原演示' : '模拟按 Tab'}
                        </button>
                      </div>

                      {/* Editor Document Line */}
                      <div className="rounded-xl border border-default-200 bg-background p-4 text-sm leading-relaxed text-foreground">
                        {pcPredictMode === 'correction' && (
                          <p>
                            这个接口的返回
                            {pcPredictApplied ? (
                              <span className="rounded bg-success/15 px-1 py-0.5 font-semibold text-success-700 dark:text-success">
                                格式
                              </span>
                            ) : (
                              <span className="text-danger underline decoration-danger decoration-wavy underline-offset-4">
                                格试
                              </span>
                            )}
                            不太对，麻烦后端同学核对一下字段类型。
                          </p>
                        )}
                        {pcPredictMode === 'preedit' && (
                          <p>
                            请先打开左侧的{' '}
                            {pcPredictApplied ? (
                              <span className="rounded bg-success/15 px-1 py-0.5 font-mono font-semibold text-success-700 dark:text-success">
                                Document
                              </span>
                            ) : (
                              <span className="font-mono text-primary underline decoration-primary underline-offset-4">
                                Documetn
                              </span>
                            )}{' '}
                            目录查看配置模板。
                          </p>
                        )}
                        {pcPredictMode === 'predict' && (
                          <p>
                            周末天气预报不错，准备带家人去
                            {pcPredictApplied && (
                              <span className="rounded bg-success/15 px-1 py-0.5 font-semibold text-success-700 dark:text-success">
                                郊外露营
                              </span>
                            )}
                            <span className="ml-0.5 inline-block h-4 w-0.5 animate-pulse bg-primary align-middle motion-reduce:animate-none" />
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-default-500">
                      <span>无需退格重打，输入打断、超时或无建议均不扣额度</span>
                      <span className="font-mono text-[11px] text-default-400">支持 macOS · Windows · Linux</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ================================================================
          SECTION 2: COMPLETE MOBILE PHONE + KEYBOARD SHOWCASE
         ================================================================ */}
      <section
        id="mobile-showcase"
        aria-labelledby="mobile-showcase-heading"
        className="surface-panel overflow-hidden rounded-2xl"
      >
        <div className="flex flex-col gap-3 border-b border-default-200/80 bg-content2/45 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/12 text-primary">
              <IconDeviceMobile className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2 id="mobile-showcase-heading" className="text-base font-semibold text-foreground">
                移动端完整键盘示例
              </h2>
              <p className="text-xs text-default-500">
                iOS / Android 原生输入法键盘内直接完成边打边译、润色翻译、云联想与错字修复
              </p>
            </div>
          </div>

          <div
            role="tablist"
            aria-label="移动端 AI 场景切换"
            className="flex items-center gap-1 overflow-x-auto pb-0.5 sm:pb-0"
          >
            {MOBILE_TABS.map((tab, index) => {
              const selected = mobileScene === tab.key
              return (
                <button
                  key={tab.key}
                  ref={el => { mobileTabNav.refs.current[tab.key] = el }}
                  id={`mobile-tab-${tab.key}`}
                  role="tab"
                  type="button"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onKeyDown={e => mobileTabNav.onKeyDown(e, index)}
                  onClick={() => {
                    setMobileScene(tab.key)
                    setMobileLiveApplied(false)
                    setMobilePanelApplied(false)
                    setMobileCloudApplied(false)
                  }}
                  className={`relative shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                    selected
                      ? 'bg-primary/12 text-primary'
                      : 'text-default-600 hover:bg-content2 hover:text-foreground'
                  }`}
                >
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
        </div>

        <div
          role="tabpanel"
          aria-labelledby={`mobile-tab-${mobileScene}`}
          className="grid grid-cols-1 items-center gap-6 bg-gradient-to-b from-content2/50 via-background/80 to-content2/35 p-4 sm:p-6 md:grid-cols-[310px_minmax(0,1fr)]"
        >
          {/* Realistic Complete Phone Frame */}
          <div className="mx-auto w-full max-w-[310px] overflow-hidden rounded-[2rem] border-[5px] border-default-300/90 bg-background shadow-[0_20px_50px_-18px_hsl(var(--shadow-color)/0.38)] dark:border-default-200/80">
            {/* Phone Status Bar */}
            <div className="flex items-center justify-between bg-content1 px-5 pb-1.5 pt-2.5 text-[10px] font-semibold text-foreground">
              <span>9:41</span>
              <span className="h-3.5 w-16 rounded-full bg-foreground/90" aria-hidden="true" />
              <span className="inline-flex items-center gap-1 text-default-600">
                <IconWifi className="h-3 w-3" aria-hidden="true" />
                5G
              </span>
            </div>

            {/* Chat App Header */}
            <div className="flex items-center justify-between border-b border-default-200/70 bg-content1 px-3.5 py-2">
              <div className="text-xs font-semibold text-foreground">
                {mobileScene === 'live' ? 'Sarah · Overseas Team' : mobileScene === 'panel' ? '商务沟通群' : '周末出行小队'}
              </div>
              <span className="rounded bg-content2 px-1.5 py-0.5 text-[10px] text-default-500">KeyTao 键盘</span>
            </div>

            {/* Chat Messages + Input Field */}
            <div className="space-y-2 bg-background px-3 py-3 text-[11px]">
              <div className="max-w-[82%] rounded-2xl rounded-tl-sm border border-default-200/70 bg-content1 px-2.5 py-1.5 text-default-700">
                {mobileScene === 'live'
                  ? 'When can we review the launch checklist together?'
                  : mobileScene === 'panel'
                    ? '刚把最新一版报价单发群里了，有空看下。'
                    : '这周六大家有安排吗？'}
              </div>

              {/* Active Input Bar */}
              <div className="rounded-xl border border-default-200 bg-content1 px-2.5 py-2 text-xs text-foreground">
                {mobileScene === 'live' && (
                  <span className={mobileLiveApplied ? 'rounded bg-success/15 px-1 font-medium text-success-700 dark:text-success' : ''}>
                    {mobileLiveApplied
                      ? MOBILE_LIVE_TRANSLATIONS[mobileLiveLang]
                      : '我们明天下午三点同步一下上线清单'}
                  </span>
                )}
                {mobileScene === 'panel' && (
                  <span className={mobilePanelApplied ? 'rounded bg-success/15 px-1 font-medium text-success-700 dark:text-success' : ''}>
                    {mobilePanelApplied ? mobilePanelResult : MOBILE_PANEL_SOURCE}
                  </span>
                )}
                {mobileScene === 'cloud' && (
                  mobileCloudMode === 'correction' ? (
                    <span>
                      我今天去
                      {mobileCloudApplied ? (
                        <span className="rounded bg-success/15 px-1 font-semibold text-success-700 dark:text-success">吃饭</span>
                      ) : (
                        <span className="text-danger underline decoration-danger decoration-wavy">吃反</span>
                      )}
                      后再过来
                    </span>
                  ) : (
                    <span>
                      周末准备去
                      {mobileCloudApplied && (
                        <span className="rounded bg-success/15 px-1 font-semibold text-success-700 dark:text-success">郊外露营</span>
                      )}
                    </span>
                  )
                )}
                <span className="ml-0.5 inline-block h-3.5 w-0.5 animate-pulse bg-primary align-middle motion-reduce:animate-none" />
              </div>
            </div>

            {/* === KEYBOARD AREA === */}
            <div className="border-t border-default-200/80 bg-content2/85">
              {/* Mobile Scene 1: Live Translate Bar + Full QWERTY Keyboard */}
              {mobileScene === 'live' && (
                <>
                  {/* Floating Live Translate Strip */}
                  <div className="border-b border-primary/20 bg-content1/95 px-2.5 py-2">
                    <div className="flex items-center gap-1.5">
                      <span className="shrink-0 rounded-full bg-primary/14 px-2 py-0.5 text-[10px] font-semibold text-primary">
                        ⚡ {TRANSLATE_LANGS.find(l => l.key === mobileLiveLang)?.short} ▾
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-foreground">
                        {MOBILE_LIVE_TRANSLATIONS[mobileLiveLang]}
                      </span>
                      <button
                        type="button"
                        onClick={() => setMobileLiveApplied(v => !v)}
                        className="shrink-0 rounded-full bg-primary px-2 py-0.5 text-[10px] font-semibold text-primary-foreground"
                      >
                        {mobileLiveApplied ? '还原' : '替换'}
                      </button>
                    </div>
                  </div>
                  <MobileQwertyKeyboard />
                </>
              )}

              {/* Mobile Scene 2: Full Keyboard-Embedded AI Polish / Translate Panel */}
              {mobileScene === 'panel' && (
                <div className="space-y-2 p-2.5 text-[11px]">
                  {/* Top Mode Bar */}
                  <div className="flex items-center justify-between gap-1">
                    <div className="inline-flex rounded-lg border border-default-200 bg-background p-0.5">
                      <button
                        type="button"
                        onClick={() => { setMobilePanelMode('polish'); setMobilePanelApplied(false) }}
                        className={`rounded-md px-2 py-0.5 text-[10.5px] font-medium ${
                          mobilePanelMode === 'polish' ? 'bg-primary text-primary-foreground' : 'text-default-600'
                        }`}
                      >
                        润色
                      </button>
                      <button
                        type="button"
                        onClick={() => { setMobilePanelMode('translate'); setMobilePanelApplied(false) }}
                        className={`rounded-md px-2 py-0.5 text-[10.5px] font-medium ${
                          mobilePanelMode === 'translate' ? 'bg-primary text-primary-foreground' : 'text-default-600'
                        }`}
                      >
                        翻译
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMobileScene('live')}
                      className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary"
                    >
                      ⚡ 边打边译
                    </button>
                  </div>

                  {/* Style or Language Pills */}
                  <div className="flex flex-wrap gap-1">
                    {mobilePanelMode === 'polish'
                      ? POLISH_STYLES.map(s => (
                          <button
                            key={s.key}
                            type="button"
                            onClick={() => { setMobilePanelStyle(s.key); setMobilePanelApplied(false) }}
                            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                              mobilePanelStyle === s.key
                                ? 'bg-foreground text-background'
                                : 'bg-content1 text-default-600'
                            }`}
                          >
                            {s.label}
                          </button>
                        ))
                      : TRANSLATE_LANGS.map(l => (
                          <button
                            key={l.key}
                            type="button"
                            onClick={() => { setMobilePanelLang(l.key); setMobilePanelApplied(false) }}
                            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                              mobilePanelLang === l.key
                                ? 'bg-foreground text-background'
                                : 'bg-content1 text-default-600'
                            }`}
                          >
                            {l.short}
                          </button>
                        ))}
                  </div>

                  {/* Generated Output Card */}
                  <div className="min-h-[68px] rounded-xl border border-primary/25 bg-content1 p-2.5 text-[11.5px] font-medium leading-relaxed text-foreground">
                    {mobilePanelResult}
                  </div>

                  {/* Bottom Action Row */}
                  <div className="grid grid-cols-3 gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={() => setMobilePanelApplied(true)}
                      className="rounded-lg bg-primary py-1.5 text-[10.5px] font-semibold text-primary-foreground"
                    >
                      替换原文
                    </button>
                    <button
                      type="button"
                      onClick={() => setMobilePanelApplied(true)}
                      className="rounded-lg border border-default-200 bg-content1 py-1.5 text-[10.5px] font-medium text-foreground"
                    >
                      插入
                    </button>
                    <button
                      type="button"
                      onClick={() => setMobilePanelApplied(false)}
                      className="rounded-lg border border-default-200 bg-content1 py-1.5 text-[10.5px] font-medium text-default-600"
                    >
                      还原
                    </button>
                  </div>
                </div>
              )}

              {/* Mobile Scene 3: suggestions inside the candidate row of the keyboard */}
              {mobileScene === 'cloud' && (
                <MobileQwertyKeyboard
                  row={
                    mobileCloudApplied ? undefined : (
                      <>
                        <KeytaoSparkleIcon className="h-3.5 w-3.5 shrink-0 text-primary" />
                        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                          {mobileCloudMode === 'correction' ? (
                            <button
                              type="button"
                              onClick={() => setMobileCloudApplied(true)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-primary px-2 py-0.5 font-semibold text-primary-foreground"
                            >
                              <span className="font-normal line-through opacity-80">吃反</span>
                              <span aria-hidden="true">→</span>
                              <span>吃饭</span>
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => setMobileCloudApplied(true)}
                                className="shrink-0 rounded-md bg-primary px-2 py-0.5 font-semibold text-primary-foreground"
                              >
                                郊外露营
                              </button>
                              <span className="shrink-0 px-2 py-0.5">附近公园</span>
                              <span className="shrink-0 px-2 py-0.5">看电影</span>
                            </>
                          )}
                        </div>
                        <IconX className="h-3.5 w-3.5 shrink-0 text-default-600" aria-hidden="true" />
                      </>
                    )
                  }
                />
              )}
            </div>
          </div>

          {/* Right Walkthrough / Interactive Controls beside the Phone */}
          <div className="space-y-4">
            {mobileScene === 'live' && (
              <>
                <div className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
                  <IconBolt className="h-3.5 w-3.5" />
                  手机键盘内置「边打边译」
                </div>
                <h3 className="text-lg font-bold text-foreground">
                  打中文，停顿半秒自动译成地道外语
                </h3>
                <p className="text-sm leading-relaxed text-default-600">
                  无需跳出微信、WhatsApp 或邮件 App。在键盘内打开「⚡ 边打边译」，正常用键道或拼音输入中文，键盘顶部实时条自动输出目标语言，轻点「替换」直接发出去。
                </p>

                <div className="space-y-2">
                  <div className="text-xs font-medium text-default-500">点击切换目标语言预览译文：</div>
                  <div className="flex flex-wrap gap-1.5">
                    {TRANSLATE_LANGS.map(l => (
                      <button
                        key={l.key}
                        type="button"
                        onClick={() => { setMobileLiveLang(l.key); setMobileLiveApplied(false) }}
                        className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                          mobileLiveLang === l.key
                            ? 'border-primary bg-primary text-primary-foreground'
                            : 'border-default-200 bg-content1 text-default-700 hover:border-default-400'
                        }`}
                      >
                        {l.label}
                      </button>
                    ))}
                  </div>
                </div>

                <ol className="space-y-2 rounded-xl border border-default-200/80 bg-content1/80 p-3.5 text-xs text-default-600">
                  <li><strong className="text-foreground">1. 打开模式：</strong>点键盘工具栏「AI」→ 点右上角「⚡ 边打边译」</li>
                  <li><strong className="text-foreground">2. 正常输入：</strong>像平时一样打中文，停顿约 0.55 秒自动生成译文</li>
                  <li><strong className="text-foreground">3. 一键替换：</strong>轻点实时条右侧「替换」，自动覆盖刚才输入的中文</li>
                </ol>
              </>
            )}

            {mobileScene === 'panel' && (
              <>
                <div className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
                  <IconPencil className="h-3.5 w-3.5" />
                  键盘内原生润色与翻译面板
                </div>
                <h3 className="text-lg font-bold text-foreground">
                  4 种润色风格 + 8 国语言互译，就在键盘里
                </h3>
                <p className="text-sm leading-relaxed text-default-600">
                  选中已有文字或刚写完一句话，点键盘工具栏「AI」立即展开面板。可直接把随口写的句子改成「正式 / 精简 / 友好 / 自然」，或互译为英/日/韩/法/德/西/俄语，支持替换原文、插入或复制。
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => { setMobilePanelMode('polish'); setMobilePanelApplied(false) }}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                      mobilePanelMode === 'polish'
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-default-200 bg-content1 text-default-700'
                    }`}
                  >
                    体验润色面板
                  </button>
                  <button
                    type="button"
                    onClick={() => { setMobilePanelMode('translate'); setMobilePanelApplied(false) }}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                      mobilePanelMode === 'translate'
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-default-200 bg-content1 text-default-700'
                    }`}
                  >
                    体验翻译面板
                  </button>
                </div>
                <div className="rounded-xl border border-default-200/80 bg-content1/80 p-3.5 text-xs leading-relaxed text-default-600">
                  <strong className="text-foreground">提示：</strong>左侧手机预览里的风格/语种按钮与「替换原文」均可直接点击，观察聊天框的实时变化。
                </div>
              </>
            )}

            {mobileScene === 'cloud' && (
              <>
                <div className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
                  <IconCloud className="h-3.5 w-3.5" />
                  候选栏联想与原地错字修复
                </div>
                <h3 className="text-lg font-bold text-foreground">
                  不用手动退格，轻点一下自动补全或修错字
                </h3>
                <p className="text-sm leading-relaxed text-default-600">
                  手机打字最容易误触同音错字。KeyTao 结合上下文自动捕捉错词，在候选栏里用删除线对比「原词 → 修正词」，轻点一次原地改好；正常输入停顿时也会推荐贴合语境的后续词句。
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => { setMobileCloudMode('predict'); setMobileCloudApplied(false) }}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                      mobileCloudMode === 'predict'
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-default-200 bg-content1 text-default-700'
                    }`}
                  >
                    看上下文联想（去 → 郊外露营）
                  </button>
                  <button
                    type="button"
                    onClick={() => { setMobileCloudMode('correction'); setMobileCloudApplied(false) }}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                      mobileCloudMode === 'correction'
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-default-200 bg-content1 text-default-700'
                    }`}
                  >
                    看错字修复（吃反 → 吃饭）
                  </button>
                </div>
                <div className="rounded-xl border border-default-200/80 bg-content1/80 p-3.5 text-xs leading-relaxed text-default-600">
                  <strong className="text-foreground">iOS 注意事项：</strong>需在系统「设置 → 通用 → 键盘 → KeyTao」开启「允许完全访问」，即可与 Android 一致使用全部云端 AI 能力。
                </div>
              </>
            )}
          </div>
        </div>
      </section>
    </div>
  )
}

const TOOLBAR_ICONS = [IconCursorText, IconClipboard, IconMoodSmile, IconLayoutSidebar]

/** `row` takes the place of the toolbar above the keys. */
function MobileQwertyKeyboard({ row }: { row?: ReactNode }) {
  return (
    <div className="select-none space-y-1.5 px-1.5 pb-2.5 pt-2 text-[11px] font-medium text-foreground">
      <div className="flex h-6 items-center gap-1.5 px-1.5">
        {row ?? (
          <div className="flex flex-1 items-center justify-between text-default-700" aria-hidden="true">
            <IconLayoutGrid className="h-4 w-4" />
            <span className="text-xs font-semibold">中</span>
            <IconSparkles className="h-4 w-4 text-primary" />
            {TOOLBAR_ICONS.map((Icon, index) => (
              <Icon key={index} className="h-4 w-4" />
            ))}
            <IconKeyboardHide className="h-4 w-4" />
          </div>
        )}
      </div>

      {/* Row 1 */}
      <div className="grid grid-cols-10 gap-1">
        {QWERTY_ROWS[0].map(k => (
          <div
            key={k}
            className="flex h-7 items-center justify-center rounded-md bg-content1 shadow-[0_1px_0_rgba(0,0,0,0.12)]"
          >
            {k}
          </div>
        ))}
      </div>

      {/* Row 2 */}
      <div className="mx-3 grid grid-cols-9 gap-1">
        {QWERTY_ROWS[1].map(k => (
          <div
            key={k}
            className="flex h-7 items-center justify-center rounded-md bg-content1 shadow-[0_1px_0_rgba(0,0,0,0.12)]"
          >
            {k}
          </div>
        ))}
      </div>

      {/* Row 3 */}
      <div className="grid grid-cols-[1.35fr_repeat(7,1fr)_1.35fr] gap-1">
        <div className="flex h-7 items-center justify-center rounded-md bg-default-200/80 text-[10px] text-default-600">
          ⇧
        </div>
        {QWERTY_ROWS[2].map(k => (
          <div
            key={k}
            className="flex h-7 items-center justify-center rounded-md bg-content1 shadow-[0_1px_0_rgba(0,0,0,0.12)]"
          >
            {k}
          </div>
        ))}
        <div className="flex h-7 items-center justify-center rounded-md bg-primary/15 text-[10px] text-primary">
          ⌫
        </div>
      </div>

      {/* Row 4 */}
      <div className="grid grid-cols-[1.2fr_1fr_0.9fr_3.6fr_0.9fr_1.4fr] gap-1">
        <div className="flex h-7 items-center justify-center rounded-md bg-default-200/80 text-[10px] text-default-600">
          123
        </div>
        <div className="flex h-7 items-center justify-center rounded-md bg-default-200/80 text-[10px] text-default-600">
          中
        </div>
        <div className="flex h-7 items-center justify-center rounded-md bg-content1 text-[10px]">
          ，
        </div>
        <div className="flex h-7 items-center justify-center rounded-md bg-primary/16 text-[10.5px] font-semibold text-primary shadow-[0_1px_0_rgba(0,0,0,0.08)]">
          键道6
        </div>
        <div className="flex h-7 items-center justify-center rounded-md bg-content1 text-[10px]">
          。
        </div>
        <div className="flex h-7 items-center justify-center rounded-md bg-primary/20 text-[10px] font-semibold text-primary">
          ↵
        </div>
      </div>
    </div>
  )
}

export function AiFeatureIconsLegend() {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <div className="flex items-start gap-2.5 rounded-xl border border-default-200/80 bg-content1/85 p-3.5">
        <IconShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
        <div>
          <div className="text-xs font-semibold text-foreground">两阶段确认 · 打断不扣费</div>
          <p className="mt-0.5 text-[11px] leading-relaxed text-default-500">
            云端联想采用两阶段确认协议，打字打断、超时或无有效建议时均不扣额度。
          </p>
        </div>
      </div>
      <div className="flex items-start gap-2.5 rounded-xl border border-default-200/80 bg-content1/85 p-3.5">
        <IconLanguage className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <div>
          <div className="text-xs font-semibold text-foreground">4 种风格 · 8 国语言</div>
          <p className="mt-0.5 text-[11px] leading-relaxed text-default-500">
            中/英/日/韩/法/德/西/俄自动识别互译，保留代码与格式。
          </p>
        </div>
      </div>
      <div className="flex items-start gap-2.5 rounded-xl border border-default-200/80 bg-content1/85 p-3.5">
        <IconSparkles className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <div>
          <div className="text-xs font-semibold text-foreground">五端账号互通</div>
          <p className="mt-0.5 text-[11px] leading-relaxed text-default-500">
            一次订阅同时覆盖 macOS、Windows、Linux、iOS 与 Android。
          </p>
        </div>
      </div>
    </div>
  )
}
