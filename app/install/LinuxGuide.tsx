'use client'

import { useRef, useState } from 'react'
import { IconCheck, IconCopy } from '@tabler/icons-react'
import type { AppInstallerVariant, AppReleaseChannel } from '@/lib/appReleases'
import {
  formatLinuxSupportedSummary,
  getLinuxInstallCommand,
  LINUX_AI_PROMPT,
  LINUX_APP_RELEASES_URL,
  LINUX_DOCS_URL,
  LINUX_DOWNLOAD_CARDS,
  LINUX_INSTALL_COMMANDS,
  LINUX_NIX_DOCS_URL,
} from '@/lib/linuxInstall'

type LinuxTabId = 'cmd' | 'ai' | 'manual'

const TABS: readonly { id: LinuxTabId; label: string }[] = [
  { id: 'cmd', label: '一条命令' },
  { id: 'ai', label: '让 AI 帮你装' },
  { id: 'manual', label: '自己下载' },
]

interface LinuxGuideProps {
  channel?: AppReleaseChannel
  linuxVariants?: readonly AppInstallerVariant[]
  releaseUrl?: string
}

function CommandBlock({
  code,
  copyId,
  copiedId,
  onCopy,
}: {
  code: string
  copyId: string
  copiedId: string | null
  onCopy: (id: string, text: string) => void
}) {
  const isCopied = copiedId === copyId
  return (
    <div className="my-3.5 flex flex-col items-stretch gap-2.5 rounded-xl border border-default-200/20 bg-[#101724] p-3.5 text-[#e8eefb] dark:border-default-200/60 dark:bg-[#0b111c] sm:flex-row sm:items-center sm:pl-4.5">
      <code className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-[13.5px] leading-[1.7]">
        {code}
      </code>
      <button
        type="button"
        onClick={() => onCopy(copyId, code)}
        className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-primary px-3.5 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        {isCopied ? (
          <>
            <IconCheck className="h-3.5 w-3.5" aria-hidden="true" />
            已复制
          </>
        ) : (
          <>
            <IconCopy className="h-3.5 w-3.5" aria-hidden="true" />
            复制
          </>
        )}
      </button>
    </div>
  )
}

export default function LinuxGuide({
  channel = 'stable',
  linuxVariants = [],
  releaseUrl = LINUX_APP_RELEASES_URL,
}: LinuxGuideProps) {
  const [activeTab, setActiveTab] = useState<LinuxTabId>('cmd')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  const variantById = new Map(linuxVariants.map(v => [v.id, v]))
  const supportedSummary = formatLinuxSupportedSummary()
  const installCommand = getLinuxInstallCommand(channel)

  async function handleCopy(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      setTimeout(() => setCopiedId(cur => (cur === id ? null : cur)), 1800)
    } catch {
      // Ignore clipboard failures
    }
  }

  function handleTabKeyDown(e: React.KeyboardEvent, idx: number) {
    let nextIdx: number | null = null
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (idx + 1) % TABS.length
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (idx - 1 + TABS.length) % TABS.length
    else if (e.key === 'Home') nextIdx = 0
    else if (e.key === 'End') nextIdx = TABS.length - 1
    if (nextIdx !== null) {
      e.preventDefault()
      const next = TABS[nextIdx].id
      setActiveTab(next)
      tabRefs.current[next]?.focus()
    }
  }

  return (
    <div className="text-[15px] leading-[1.65] text-foreground">
      <h2 id="linux-guide-heading" className="mb-3.5 text-[22px] font-semibold tracking-tight text-foreground">
        Linux 安装
      </h2>

      <div
        role="tablist"
        aria-label="Linux 安装方式"
        className="inline-flex max-w-full gap-1 overflow-x-auto rounded-xl border border-default-200/80 bg-default-100/80 p-1"
      >
        {TABS.map((tab, idx) => {
          const isSelected = activeTab === tab.id
          return (
            <button
              key={tab.id}
              ref={el => {
                tabRefs.current[tab.id] = el
              }}
              id={`linux-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={`linux-panel-${tab.id}`}
              tabIndex={isSelected ? 0 : -1}
              onKeyDown={e => handleTabKeyDown(e, idx)}
              onClick={() => setActiveTab(tab.id)}
              className={`whitespace-nowrap rounded-[9px] px-3.5 py-1.5 text-sm transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                isSelected
                  ? 'bg-content1 font-semibold text-foreground shadow-xs'
                  : 'text-default-600 hover:text-foreground'
              }`}
            >
              {tab.label}
            </button>
          )
        })}
      </div>

      {/* Tab 1: One-liner */}
      <div
        id="linux-panel-cmd"
        role="tabpanel"
        aria-labelledby="linux-tab-cmd"
        hidden={activeTab !== 'cmd'}
      >
        <CommandBlock
          code={installCommand}
          copyId="linux-cmd"
          copiedId={copiedId}
          onCopy={handleCopy}
        />
        <p className="mt-2 text-sm text-default-500">
          {supportedSummary}NixOS 看
          <a
            href={LINUX_NIX_DOCS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="whitespace-nowrap underline underline-offset-4 transition-colors hover:text-foreground"
          >
            这里
          </a>
          。
        </p>
      </div>

      {/* Tab 2: AI Agent */}
      <div
        id="linux-panel-ai"
        role="tabpanel"
        aria-labelledby="linux-tab-ai"
        hidden={activeTab !== 'ai'}
      >
        <CommandBlock
          code={LINUX_AI_PROMPT}
          copyId="linux-ai"
          copiedId={copiedId}
          onCopy={handleCopy}
        />
        <p className="mt-2 text-sm text-default-500">
          发给 Claude Code、Codex、Gemini CLI 这类能在终端里操作的 AI。
        </p>
      </div>

      {/* Tab 3: Manual Download */}
      <div
        id="linux-panel-manual"
        role="tabpanel"
        aria-labelledby="linux-tab-manual"
        hidden={activeTab !== 'manual'}
      >
        <div className="mt-3.5 mb-2 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {LINUX_DOWNLOAD_CARDS.map(card => {
            const variant = variantById.get(card.variantId)
            const href = variant?.url ?? releaseUrl
            const isExternal = !variant?.url
            return (
              <a
                key={card.variantId}
                href={href}
                target={isExternal ? '_blank' : undefined}
                rel={isExternal ? 'noopener noreferrer' : undefined}
                className="rounded-xl border border-default-200 bg-background/85 px-3.5 py-3 font-semibold text-foreground transition-colors hover:border-primary/60 hover:bg-content2/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <span className="block text-sm">{card.title}</span>
                <small className="mt-0.5 block text-xs font-normal text-default-500">
                  {card.distros}
                </small>
              </a>
            )
          })}
        </div>
        <CommandBlock
          code={LINUX_INSTALL_COMMANDS.manual}
          copyId="linux-manual"
          copiedId={copiedId}
          onCopy={handleCopy}
        />
      </div>

      {/* After Install */}
      <h3 className="mt-6.5 mb-2.5 text-base font-semibold text-foreground">装好以后</h3>
      <p className="my-2.5 text-[15px] text-default-700">
        注销，再登录一次。打开 KeyTao，跟着提示装好方案，就可以打字了。
      </p>

      <div className="grid grid-cols-1 gap-1 border-t border-default-200/80 py-3 sm:grid-cols-[96px_1fr] sm:gap-x-4">
        <b className="font-semibold text-foreground">GNOME</b>
        <span className="text-default-700">
          设置 → 键盘 → 输入源里添加 KeyTao，再按{' '}
          <kbd className="rounded-md border border-default-300 bg-default-100/80 px-1.5 py-0.5 font-mono text-[13px] text-foreground">
            Super
          </kbd>{' '}
          <kbd className="rounded-md border border-default-300 bg-default-100/80 px-1.5 py-0.5 font-mono text-[13px] text-foreground">
            空格
          </kbd>{' '}
          切换。
        </span>
      </div>
      <div className="grid grid-cols-1 gap-1 border-t border-default-200/80 py-3 sm:grid-cols-[96px_1fr] sm:gap-x-4">
        <b className="font-semibold text-foreground">KDE</b>
        <span className="text-default-700">
          Wayland 登录后直接打字；X11 需设{' '}
          <code className="rounded bg-default-100 px-1 py-0.5 font-mono text-[13px] text-foreground">
            XMODIFIERS=@im=keytao
          </code>
          。
        </span>
      </div>
      <div className="grid grid-cols-1 gap-1 border-t border-default-200/80 py-3 sm:grid-cols-[96px_1fr] sm:gap-x-4">
        <b className="font-semibold text-foreground">其他桌面</b>
        <span className="text-default-700">
          X11 需设{' '}
          <code className="rounded bg-default-100 px-1 py-0.5 font-mono text-[13px] text-foreground">
            XMODIFIERS=@im=keytao
          </code>
          ；Sway、Hyprland 把{' '}
          <code className="rounded bg-default-100 px-1 py-0.5 font-mono text-[13px] text-foreground">
            keytao-ime
          </code>{' '}
          加进开机启动。
        </span>
      </div>

      {/* Troubleshooting */}
      <h3 className="mt-6.5 mb-2.5 text-base font-semibold text-foreground">打不出字？</h3>
      <CommandBlock
        code={LINUX_INSTALL_COMMANDS.check}
        copyId="linux-check"
        copiedId={copiedId}
        onCopy={handleCopy}
      />
      <p className="mt-2 text-sm text-default-500">
        它会找出原因，告诉你怎么修。卸载把 --check 换成 --uninstall。{' '}
        <a
          href={LINUX_DOCS_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="whitespace-nowrap underline underline-offset-4 transition-colors hover:text-foreground"
        >
          详细文档
        </a>
      </p>
    </div>
  )
}
