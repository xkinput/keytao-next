'use client'

import { useEffect, useState } from 'react'
import Image from 'next/image'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Button, Modal, ModalBody, ModalContent, ModalFooter } from '@/lib/heroui-compat'
import {
  IconArrowRight,
  IconArrowUpRight,
  IconBook2,
  IconDownload,
  IconKeyboard,
  IconPencilPlus,
  IconUsersGroup,
  IconX,
} from '@tabler/icons-react'
import { useKeytaoIntroStore } from '@/lib/store/keytaoIntro'
import { KEYTAO_QQ_GROUP_URL } from '@/lib/constants/community'

const DOCS_URL = 'https://keytao-docs.rea.ink/'

interface IntroStep {
  number: string
  tag: string
  icon: React.ComponentType<{ className?: string; stroke?: number }>
  title: string
  description: string
  href: string
  hrefLabel: string
  external?: boolean
}

const INTRO_STEPS: IntroStep[] = [
  {
    number: '01',
    tag: '认识方案',
    icon: IconBook2,
    title: '键道是什么',
    description: '融合形码、音码与顶功输入，记忆负担小、重码率低，让你更快进入连贯打字状态。',
    href: DOCS_URL,
    hrefLabel: '查看键道文档',
    external: true,
  },
  {
    number: '02',
    tag: '跨端上手',
    icon: IconDownload,
    title: '安装从哪里开始',
    description: '按系统挑选 KeyTao 客户端或 Rime 方案；装好后即可进入在线练习与词库管理。',
    href: '/install',
    hrefLabel: '查看安装引导',
  },
  {
    number: '03',
    tag: '词库共建',
    icon: IconPencilPlus,
    title: '加词怎么工作',
    description: '提交词条自动生成批次与提议，经社区讨论与维护者审核后同步回官方词库仓库。',
    href: '/',
    hrefLabel: '直接开始加词',
  },
]

interface CandidateOption {
  label: string
  word: string
  active?: boolean
}

interface TypingDemoItem {
  id: string
  label: string
  keys: string[]
  badge: string
  candidates: CandidateOption[]
}

// Authentic KeyTao 6 dictionary codes verified against xkinput/KeyTao Rime/keytao.phrase.dict.yaml
const TYPING_DEMOS: TypingDemoItem[] = [
  {
    id: 'keytao',
    label: '键道',
    keys: ['j', 'm', 'd', 'z', 'i'],
    badge: 'i 键顶功选重',
    candidates: [
      { label: '1', word: '见到' },
      { label: 'a', word: '鸡毛掸子' },
      { label: 'i', word: '键道', active: true },
      { label: 'o', word: '剪刀' },
    ],
  },
  {
    id: 'starry',
    label: '星空',
    keys: ['x', 'g', 'k', 'y'],
    badge: '四码无重直出',
    candidates: [{ label: '1', word: '星空', active: true }],
  },
  {
    id: 'dict',
    label: '词库',
    keys: ['c', 'k', 'k', 'j'],
    badge: '四码无重直出',
    candidates: [{ label: '1', word: '词库', active: true }],
  },
  {
    id: 'flow',
    label: '流畅',
    keys: ['l', 'q', 'j', 'p'],
    badge: '形音双拼',
    candidates: [
      { label: '1', word: '流畅', active: true },
      { label: 'a', word: '流场' },
    ],
  },
]

const HERO_PILLARS = ['形音融合', '顶功低重', '开源免费']

export default function KeytaoIntroModal() {
  const pathname = usePathname()
  const isOpen = useKeytaoIntroStore((state) => state.isOpen)
  const hasSeenIntro = useKeytaoIntroStore((state) => state.hasSeenIntro)
  const hasHydrated = useKeytaoIntroStore((state) => state.hasHydrated)
  const hasAutoOpened = useKeytaoIntroStore((state) => state.hasAutoOpened)
  const openIntroModal = useKeytaoIntroStore((state) => state.openIntroModal)
  const acknowledgeIntroModal = useKeytaoIntroStore((state) => state.acknowledgeIntroModal)
  const markAutoOpened = useKeytaoIntroStore((state) => state.markAutoOpened)

  const [demoIndex, setDemoIndex] = useState(0)
  const [isDemoPaused, setIsDemoPaused] = useState(false)

  useEffect(() => {
    if (pathname !== '/' || !hasHydrated || hasSeenIntro || hasAutoOpened) return
    markAutoOpened()
    openIntroModal()
  }, [hasAutoOpened, hasHydrated, hasSeenIntro, markAutoOpened, openIntroModal, pathname])

  useEffect(() => {
    if (!isOpen || isDemoPaused) return
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return
    }
    const timer = window.setInterval(() => {
      setDemoIndex((prev) => (prev + 1) % TYPING_DEMOS.length)
    }, 3600)
    return () => window.clearInterval(timer)
  }, [isOpen, isDemoPaused])

  const activeDemo = TYPING_DEMOS[demoIndex]

  return (
    <Modal
      isOpen={isOpen}
      onClose={acknowledgeIntroModal}
      size="4xl"
      scrollBehavior="inside"
      backdrop="blur"
      hideCloseButton
      classNames={{
        backdrop: '!z-[70] bg-background/55 dark:bg-black/65',
        wrapper: '!z-[70] p-3 sm:p-5',
      }}
      className="w-[min(calc(100vw-1.5rem),900px)] max-w-none"
    >
      <ModalContent
        aria-labelledby="keytao-intro-title"
        className="relative mx-auto flex w-[min(calc(100vw-1.5rem),900px)] max-w-none max-h-[calc(100dvh-1.5rem)] flex-col overflow-hidden rounded-[24px] border border-default-200/85 bg-content1 !p-0 text-foreground shadow-[0_32px_96px_-18px_hsl(var(--shadow-color)/0.38),inset_0_1px_0_color-mix(in_oklab,white_20%,transparent)] sm:max-h-[calc(100dvh-2.5rem)] dark:border-white/[0.09] dark:shadow-[0_36px_110px_-16px_rgba(2,6,23,0.78),inset_0_1px_0_rgba(255,255,255,0.08)]"
      >
        {/* Ambient architectural backdrop strictly scoped to the upper band */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-72 overflow-hidden"
        >
          <div
            className="absolute -right-24 -top-28 h-80 w-80 rounded-full opacity-[0.14] blur-3xl dark:opacity-[0.2]"
            style={{
              background:
                'radial-gradient(circle, var(--neon-cyan) 0%, color-mix(in oklab, var(--neon-violet) 72%, transparent) 52%, transparent 74%)',
            }}
          />
          <div
            className="absolute -left-20 -top-24 h-64 w-64 rounded-full opacity-[0.08] blur-3xl dark:opacity-[0.12]"
            style={{
              background: 'radial-gradient(circle, var(--neon-cyan) 0%, transparent 70%)',
            }}
          />
          <div
            className="absolute inset-0 opacity-[0.42] dark:opacity-[0.26]"
            style={{
              backgroundImage:
                'linear-gradient(90deg, color-mix(in oklab, var(--separator) 28%, transparent) 1px, transparent 1px), linear-gradient(180deg, color-mix(in oklab, var(--separator) 24%, transparent) 1px, transparent 1px)',
              backgroundSize: '36px 36px',
              maskImage: 'linear-gradient(180deg, black 0%, transparent 86%)',
              WebkitMaskImage: 'linear-gradient(180deg, black 0%, transparent 86%)',
            }}
          />
        </div>

        {/* Minimal top bar */}
        <header className="relative z-10 flex items-center justify-between px-5 pt-4 pb-2 sm:px-7 sm:pt-5">
          <div className="flex items-center gap-2.5">
            <Image
              src="/logo.png"
              alt="KeyTao 星空键道图标"
              width={28}
              height={28}
              className="h-7 w-7 shrink-0 object-contain"
            />
            <div className="flex items-baseline gap-2">
              <span className="text-sm font-semibold tracking-tight text-foreground">键道</span>
              <span className="font-mono text-[11px] font-medium tracking-[0.08em] text-default-400">
                KEYTAO
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="hidden select-none items-center rounded-md border border-default-200/70 bg-content2/60 px-1.5 py-0.5 font-mono text-[10px] text-default-400 sm:inline-flex">
              ESC
            </span>
            <Button
              isIconOnly
              variant="light"
              radius="full"
              className="h-8 w-8 min-w-8 rounded-full border border-default-200/70 bg-content2/55 text-default-500 transition-[background-color,color,border-color,transform] duration-200 hover:border-default-300 hover:bg-content2 hover:text-foreground active:scale-95"
              aria-label="关闭键道介绍弹窗"
              onPress={acknowledgeIntroModal}
            >
              <IconX aria-hidden="true" className="h-4 w-4" />
            </Button>
          </div>
        </header>

        <ModalBody className="relative z-10 min-h-0 flex-1 overflow-y-auto overscroll-contain !px-5 !pt-2 !pb-5 sm:!px-7 sm:!pt-3 sm:!pb-6">
          {/* Hero: Asymmetric editorial copy + signature KeyTao live stage */}
          <div className="grid gap-5 md:grid-cols-[minmax(0,1.12fr)_minmax(0,0.88fr)] md:items-center md:gap-7">
            <div className="min-w-0">
              <p className="page-kicker">初次见面 · 星空键道 6</p>

              <h1
                id="keytao-intro-title"
                className="mt-3 text-[clamp(1.65rem,3vw,2.4rem)] font-bold leading-[1.15] tracking-[-0.025em] text-foreground text-balance"
              >
                <span className="block">键道，把输入和词库</span>
                <span className="inline-block bg-gradient-to-r from-foreground via-foreground to-primary bg-clip-text text-transparent dark:to-[var(--neon-cyan)]">
                  协作连成一条路径。
                </span>
              </h1>

              <p className="mt-3.5 max-w-[29rem] text-sm leading-[1.7] text-default-500 text-pretty sm:text-[15px]">
                你可以先安装方案，再进入在线练习，最后参与社区加词。这里把文档、安装与词库协作串成同一套入口。
              </p>

              <ul
                aria-label="键道核心特点"
                className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs font-medium text-default-500"
              >
                {HERO_PILLARS.map((pillar, index) => (
                  <li key={pillar} className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={
                        index === 0
                          ? 'h-1.5 w-1.5 rounded-full bg-[var(--neon-cyan)]'
                          : index === 1
                            ? 'h-1.5 w-1.5 rounded-full bg-primary'
                            : 'h-1.5 w-1.5 rounded-full bg-[var(--neon-violet)]'
                      }
                    />
                    {pillar}
                  </li>
                ))}
              </ul>
            </div>

            {/* Right: KeyTao Signature Stage (Floating emblem + live authentic candidate bar) */}
            <div
              onMouseEnter={() => setIsDemoPaused(true)}
              onMouseLeave={() => setIsDemoPaused(false)}
              onFocusCapture={() => setIsDemoPaused(true)}
              onBlurCapture={() => setIsDemoPaused(false)}
              className="group/stage relative overflow-hidden rounded-2xl border border-default-200/80 bg-gradient-to-b from-content2/75 via-content2/45 to-background/80 p-4 dark:border-white/[0.08] dark:from-white/[0.04] dark:via-content2/40 dark:to-background/65"
            >
              {/* Top edge light refraction */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-[var(--neon-cyan)]/55 to-transparent"
              />

              {/* Subtle dot pattern */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 opacity-45 dark:opacity-35"
                style={{
                  backgroundImage:
                    'radial-gradient(color-mix(in oklab, var(--muted) 32%, transparent) 1px, transparent 1px)',
                  backgroundSize: '16px 16px',
                }}
              />

              {/* Floating emblem centerpiece */}
              <div className="relative flex flex-col items-center pt-1 pb-3.5">
                <div className="relative flex h-24 w-24 items-center justify-center sm:h-[104px] sm:w-[104px]">
                  <div
                    aria-hidden="true"
                    className="absolute inset-1 rounded-full opacity-35 blur-2xl transition-opacity duration-500 group-hover/stage:opacity-55 dark:opacity-45"
                    style={{
                      background:
                        'conic-gradient(from 140deg, var(--neon-cyan), var(--neon-violet), var(--neon-cyan))',
                    }}
                  />
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 rounded-full border border-dashed border-default-300/60 dark:border-white/[0.1]"
                  />
                  <Image
                    src="/logo.png"
                    alt="KeyTao 星空键道标志"
                    width={92}
                    height={92}
                    priority
                    className="relative h-[78px] w-[78px] object-contain drop-shadow-[0_10px_24px_color-mix(in_oklab,var(--neon-cyan)_24%,transparent)] sm:h-[86px] sm:w-[86px]"
                  />
                </div>
              </div>

              {/* Authentic KeyTao Candidate Bar Demo */}
              <div className="relative rounded-xl border border-default-200/90 bg-content1/95 p-3 shadow-[0_12px_28px_-14px_hsl(var(--shadow-color)/0.32)] backdrop-blur-sm dark:border-white/[0.09] dark:bg-content1/90">
                <div className="flex items-center justify-between gap-2 border-b border-default-200/70 pb-2">
                  <div className="flex items-center gap-1" aria-label={`编码 ${activeDemo.keys.join('')}`}>
                    {activeDemo.keys.map((keyChar, idx) => (
                      <kbd
                        key={`${activeDemo.id}-${idx}-${keyChar}`}
                        className="inline-flex h-[22px] min-w-[20px] items-center justify-center rounded-[5px] border border-default-200/90 bg-content2 px-1.5 font-mono text-[11px] font-semibold uppercase text-foreground shadow-[0_1px_0_color-mix(in_oklab,var(--separator)_90%,transparent)]"
                      >
                        {keyChar}
                      </kbd>
                    ))}
                    <span
                      aria-hidden="true"
                      className="ml-0.5 inline-block h-3.5 w-[1.5px] rounded-full bg-primary motion-safe:animate-pulse"
                    />
                  </div>
                  <span className="shrink-0 font-mono text-[10.5px] font-medium text-default-400">
                    {activeDemo.badge}
                  </span>
                </div>

                <div className="mt-2 flex items-center gap-1 overflow-x-auto sm:gap-1.5">
                  {activeDemo.candidates.map((cand) => (
                    <span
                      key={`${activeDemo.id}-${cand.label}-${cand.word}`}
                      className={
                        cand.active
                          ? 'inline-flex shrink-0 items-baseline gap-1 whitespace-nowrap rounded-md bg-primary/14 px-2 py-0.5 text-[12.5px] font-semibold text-primary ring-1 ring-primary/25 dark:bg-primary/20 dark:text-[var(--neon-cyan)] dark:ring-primary/35'
                          : 'inline-flex shrink-0 items-baseline gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[12px] text-default-500'
                      }
                    >
                      <span className="font-mono text-[10px] opacity-70">{cand.label}</span>
                      <span>{cand.word}</span>
                    </span>
                  ))}
                </div>
              </div>

              {/* Interactive word chips */}
              <div
                role="tablist"
                aria-label="示例词条切换"
                className="relative mt-2.5 flex items-center justify-between gap-1.5"
              >
                <span className="text-[11px] text-default-400">键道6 编码示例</span>
                <div className="flex items-center gap-1">
                  {TYPING_DEMOS.map((item, idx) => {
                    const selected = idx === demoIndex
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        onClick={() => setDemoIndex(idx)}
                        className={
                          selected
                            ? 'cursor-pointer rounded-md bg-content1 px-2 py-0.5 text-[11px] font-semibold text-foreground shadow-xs ring-1 ring-default-200/90 transition-colors dark:bg-white/[0.1] dark:ring-white/[0.12]'
                            : 'cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-medium text-default-500 transition-colors hover:bg-content1/60 hover:text-foreground'
                        }
                      >
                        {item.label}
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* Connected 3-step pathway rail (replaces generic 3-equal-card grid) */}
          <section aria-label="上手路径" className="mt-6">
            <div className="mb-2.5 flex items-center gap-3">
              <span className="font-mono text-[11px] font-semibold tracking-[0.06em] text-default-400">
                上手路径 · 01 → 03
              </span>
              <span aria-hidden="true" className="h-px flex-1 bg-default-200/70" />
            </div>

            <div className="overflow-hidden rounded-2xl border border-default-200/80 bg-content2/35 dark:border-white/[0.08] dark:bg-content2/25">
              <div className="grid grid-cols-1 divide-y divide-default-200/75 lg:grid-cols-3 lg:divide-x lg:divide-y-0 dark:divide-white/[0.07]">
                {INTRO_STEPS.map((step) => {
                  const Icon = step.icon
                  return (
                    <Link
                      key={step.number}
                      href={step.href}
                      target={step.external ? '_blank' : undefined}
                      rel={step.external ? 'noopener noreferrer' : undefined}
                      onClick={acknowledgeIntroModal}
                      className="group relative flex flex-col justify-between p-4 transition-[background-color] duration-200 hover:bg-content1/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary sm:p-5 dark:hover:bg-white/[0.035]"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold tracking-wider text-primary dark:text-[var(--neon-cyan)]">
                            <span>{step.number}</span>
                            <span aria-hidden="true" className="text-default-300">/</span>
                            <span className="font-sans text-[11px] font-medium tracking-normal text-default-400">
                              {step.tag}
                            </span>
                          </span>
                          <Icon
                            aria-hidden="true"
                            stroke={1.7}
                            className="h-[18px] w-[18px] text-default-400 transition-colors duration-200 group-hover:text-primary dark:group-hover:text-[var(--neon-cyan)]"
                          />
                        </div>

                        <h2 className="mt-3 text-[15px] font-semibold tracking-tight text-foreground">
                          {step.title}
                        </h2>
                        <p className="mt-1.5 text-[13px] leading-[1.65] text-default-500 text-pretty">
                          {step.description}
                        </p>
                      </div>

                      <div className="mt-4 flex items-center justify-between border-t border-default-200/55 pt-3 text-[13px] font-medium text-foreground/85 transition-colors duration-200 group-hover:text-primary dark:border-white/[0.06] dark:group-hover:text-[var(--neon-cyan)]">
                        <span>{step.hrefLabel}</span>
                        {step.external ? (
                          <IconArrowUpRight
                            aria-hidden="true"
                            className="h-4 w-4 shrink-0 text-default-400 transition-[transform,color] duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-primary dark:group-hover:text-[var(--neon-cyan)]"
                          />
                        ) : (
                          <IconArrowRight
                            aria-hidden="true"
                            className="h-4 w-4 shrink-0 text-default-400 transition-[transform,color] duration-200 group-hover:translate-x-0.5 group-hover:text-primary dark:group-hover:text-[var(--neon-cyan)]"
                          />
                        )}
                      </div>
                    </Link>
                  )
                })}
              </div>
            </div>
          </section>
        </ModalBody>

        <ModalFooter className="relative z-10 !mt-0 flex flex-col items-stretch gap-3 border-t border-default-200/75 bg-content2/35 !px-5 !py-3.5 !pb-[calc(env(safe-area-inset-bottom)+0.95rem)] sm:flex-row sm:items-center sm:justify-between sm:!px-7 sm:!py-4 sm:!pb-4 dark:border-white/[0.07] dark:bg-background/35">
          <div className="flex items-center justify-between gap-2 sm:block">
            <p className="text-xs leading-5 text-default-400">
              之后仍可从关于页随时重新打开。
            </p>
            <Link
              href={KEYTAO_QQ_GROUP_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-default-500 transition-colors hover:text-foreground sm:hidden"
            >
              <IconUsersGroup aria-hidden="true" className="h-3.5 w-3.5" />
              <span>QQ 群</span>
              <IconArrowUpRight aria-hidden="true" className="h-3 w-3 opacity-70" />
            </Link>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
            <div className="hidden sm:block">
              <Button
                as={Link}
                href={KEYTAO_QQ_GROUP_URL}
                target="_blank"
                rel="noopener noreferrer"
                variant="light"
                className="text-default-600 transition-colors hover:bg-content2 hover:text-foreground"
                startContent={<IconUsersGroup aria-hidden="true" className="h-4 w-4" />}
                endContent={<IconArrowUpRight aria-hidden="true" className="h-3.5 w-3.5 opacity-70" />}
              >
                加入 QQ 群
              </Button>
            </div>

            <Button
              as={Link}
              href="/practice"
              variant="bordered"
              className="w-full border-default-200/90 bg-content1 text-foreground transition-[background-color,border-color,transform] duration-200 hover:border-default-300 hover:bg-content2/70 active:scale-[0.98] sm:w-auto dark:border-white/[0.12]"
              startContent={<IconKeyboard aria-hidden="true" className="h-4 w-4" />}
              onPress={acknowledgeIntroModal}
            >
              在线练习
            </Button>

            <Button
              color="primary"
              autoFocus
              className="w-full font-semibold shadow-[0_8px_22px_-6px_color-mix(in_oklab,var(--accent)_55%,transparent)] transition-[transform,filter,box-shadow] duration-200 hover:brightness-105 active:scale-[0.98] sm:w-auto"
              endContent={<IconArrowRight aria-hidden="true" className="h-4 w-4" />}
              onPress={acknowledgeIntroModal}
            >
              开始探索
            </Button>
          </div>
        </ModalFooter>
      </ModalContent>
    </Modal>
  )
}
