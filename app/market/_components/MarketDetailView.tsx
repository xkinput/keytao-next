'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import {
  IconArrowLeft,
  IconCheck,
  IconChevronDown,
  IconCode,
  IconCopy,
  IconDownload,
  IconHeart,
  IconX,
} from '@tabler/icons-react'
import type { PublicMarketItem } from '@/lib/services/market'
import type {
  KeyboardLayerName,
  ResolvedMarketPreview,
  ResolvedPreviewImage,
} from '@/lib/services/marketPreviews'
import type { MarketSchemeInfo } from '@/lib/services/marketScheme'
import {
  buildMarketInstallUrl,
  buildMarketListHref,
  consumeInstallFallbackParam,
  firstDisplayChar,
  formatMarketBytes,
  formatMarketCount,
  formatMarketDate,
  formatSchemeVersion,
  MARKET_SCHEME_COPYRIGHT,
  sanitizeMarketSourceUrl,
} from '@/lib/marketInstall'
import { MarketPreviewImage } from './MarketPreviewImage'
import { useMarketInstall } from './MarketInstallProvider'

interface MarketDetailViewProps {
  item: PublicMarketItem
  preview: ResolvedMarketPreview | null
  schemeInfo: MarketSchemeInfo | null
  inDialog?: boolean
  onClose?: () => void
}

const KEYBOARD_LAYERS: readonly { id: KeyboardLayerName; label: string }[] = [
  { id: 'letters', label: '字母' },
  { id: 'numbers', label: '数字' },
  { id: 'symbols', label: '符号' },
]

function isPlainPrimaryClick(event: React.MouseEvent): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  )
}

function SegmentedSwitch<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: readonly { id: T; label: string }[]
  value: T
  onChange: (next: T) => void
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex rounded-lg bg-content2/90 p-0.5 ring-1 ring-default-200/70"
    >
      {options.map((opt) => {
        const active = opt.id === value
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(opt.id)}
            className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
              active
                ? 'bg-content1 text-foreground shadow-xs'
                : 'text-default-600 hover:text-foreground'
            }`}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

interface SchemeInfoRow {
  label: string
  content: React.ReactNode
}

function buildSchemeInfoRows(
  item: PublicMarketItem,
  info: MarketSchemeInfo | null,
): SchemeInfoRow[] {
  const authors: string[] = []
  const seenAuthors = new Set<string>()
  let version: string | null = null
  const switches: string[] = []
  const seenSwitches = new Set<string>()
  const reverseLookup: string[] = []
  const seenReverse = new Set<string>()
  let pageSize: number | null = null

  if (info) {
    for (const schema of info.schemas) {
      for (const author of schema.authors ?? []) {
        const trimmed = author.trim()
        if (trimmed && !seenAuthors.has(trimmed)) {
          seenAuthors.add(trimmed)
          authors.push(trimmed)
        }
      }
      if (!version) {
        version = formatSchemeVersion(schema.version)
      }
      for (const sw of schema.switches ?? []) {
        const label = sw
          .map((s) => s.trim())
          .filter(Boolean)
          .join(' / ')
        if (label && !seenSwitches.has(label)) {
          seenSwitches.add(label)
          switches.push(label)
        }
      }
      for (const rev of schema.reverseLookup ?? []) {
        const trimmed = rev.trim()
        if (trimmed && !seenReverse.has(trimmed)) {
          seenReverse.add(trimmed)
          reverseLookup.push(trimmed)
        }
      }
      if (pageSize === null && typeof schema.pageSize === 'number' && schema.pageSize > 0) {
        pageSize = schema.pageSize
      }
    }
  }

  if (authors.length === 0) {
    const fallbackAuthor = item.scheme?.author?.trim() ?? ''
    if (fallbackAuthor) authors.push(fallbackAuthor)
  }
  if (!version) {
    version = formatSchemeVersion(item.scheme?.version)
  }

  const entryCount = info && info.entryCount > 0 ? info.entryCount : (item.scheme?.entryCount ?? 0)
  const hasScripts = info?.hasScripts === true || item.scheme?.hasScripts === true
  const fileCount = info?.fileCount ?? 0
  const fileSizeBytes = info && info.totalBytes > 0 ? info.totalBytes : item.contentBytes
  const files = info?.files ?? []

  const rows: SchemeInfoRow[] = []

  if (authors.length > 0) {
    rows.push({
      label: '作者',
      content: <span className="whitespace-pre-line break-words">{authors.join('\n')}</span>,
    })
  }
  if (version) {
    rows.push({
      label: '版本',
      content: <span className="tabular-nums">{version}</span>,
    })
  }
  if (info && info.schemas.length > 0) {
    rows.push({
      label: '包含方案',
      content: (
        <div className="flex flex-wrap gap-1.5">
          {info.schemas.map((s) => (
            <span
              key={s.id}
              className="inline-flex max-w-full items-center rounded-md bg-content2 px-2 py-0.5 text-xs text-default-700 break-all"
            >
              {s.name?.trim() || s.id}
            </span>
          ))}
        </div>
      ),
    })
  }
  if (switches.length > 0) {
    rows.push({
      label: '开关',
      content: (
        <div className="flex flex-wrap gap-1.5">
          {switches.map((sw) => (
            <span
              key={sw}
              className="inline-flex max-w-full items-center rounded-md bg-content2 px-2 py-0.5 text-xs text-default-700 break-words"
            >
              {sw}
            </span>
          ))}
        </div>
      ),
    })
  }
  if (entryCount > 0) {
    rows.push({
      label: '词条',
      content: <span className="tabular-nums">{formatMarketCount(entryCount)}</span>,
    })
  }
  if (reverseLookup.length > 0) {
    rows.push({
      label: '反查',
      content: <span className="break-words">{reverseLookup.join('、')}</span>,
    })
  }
  if (pageSize !== null) {
    rows.push({
      label: '每页候选',
      content: <span className="tabular-nums">{pageSize} 个</span>,
    })
  }
  if (hasScripts) {
    rows.push({
      label: '脚本',
      content: (
        <span className="inline-flex items-center gap-1 font-medium text-warning-700 dark:text-warning">
          <IconCode className="h-4 w-4 shrink-0" aria-hidden="true" />
          含 Lua 脚本
        </span>
      ),
    })
  }
  if (fileCount > 0) {
    const summaryText = `${fileCount} 个，${formatMarketBytes(fileSizeBytes)}`
    rows.push({
      label: '文件',
      content:
        files.length > 0 ? (
          <details className="group">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 tabular-nums text-foreground hover:text-primary">
              <span>{summaryText}</span>
              <IconChevronDown
                className="h-4 w-4 shrink-0 text-default-400 transition-transform group-open:rotate-180"
                aria-hidden="true"
              />
            </summary>
            <div className="mt-2.5 max-h-56 overflow-y-auto rounded-lg border border-default-200/70 bg-background/70 divide-y divide-default-200/60">
              {files.map((file) => (
                <div
                  key={file.name}
                  className="flex items-center justify-between gap-3 px-2.5 py-1.5 text-xs"
                >
                  <span className="min-w-0 break-all text-foreground">{file.name}</span>
                  <span className="shrink-0 tabular-nums text-default-500">
                    {formatMarketBytes(file.size)}
                  </span>
                </div>
              ))}
            </div>
            {fileCount > files.length && (
              <p className="mt-1.5 text-xs text-default-500">
                仅显示体积最大的 {files.length} 个文件，共 {fileCount} 个
              </p>
            )}
          </details>
        ) : (
          <span className="tabular-nums">{summaryText}</span>
        ),
    })
  }

  return rows
}

export function MarketDetailView({
  item,
  preview,
  schemeInfo,
  inDialog = false,
  onClose,
}: MarketDetailViewProps) {
  const { triggerInstall, showNotOpenedSheet } = useMarketInstall()
  const [tone, setTone] = useState<'light' | 'dark'>('light')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const nextUrl = consumeInstallFallbackParam(window.location.href)
    if (!nextUrl) return
    window.history.replaceState(window.history.state, '', nextUrl)
    showNotOpenedSheet({ id: item.id, kind: item.kind })
  }, [item.id, item.kind, showNotOpenedSheet])

  const files = preview?.files ?? {}
  const availableLayers = KEYBOARD_LAYERS.filter((layer) =>
    Boolean(files[`${layer.id}-light`] || files[`${layer.id}-dark`]),
  )
  const [selectedLayer, setSelectedLayer] = useState<KeyboardLayerName | null>(
    availableLayers[0]?.id ?? null,
  )

  const activeLayer: KeyboardLayerName | null =
    selectedLayer && availableLayers.some((l) => l.id === selectedLayer)
      ? selectedLayer
      : (availableLayers[0]?.id ?? null)

  const isDark = tone === 'dark'
  const dateText = formatMarketDate(item.publishedAt)
  const backHref = buildMarketListHref({ kind: item.kind, sort: 'downloads', q: '' })

  const handleCopyLink = async () => {
    const shareUrl = `${window.location.origin}/market/${encodeURIComponent(item.id)}`
    try {
      await navigator.clipboard.writeText(shareUrl)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Ignore clipboard failures
    }
  }

  const handleInstallClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainPrimaryClick(event)) return
    event.preventDefault()
    triggerInstall({ id: item.id, kind: item.kind })
  }

  const pickKeyboardImage = (): ResolvedPreviewImage | null => {
    if (!activeLayer) return null
    const preferred = files[`${activeLayer}-${tone}`]
    if (preferred) return preferred
    const fallback = files[`${activeLayer}-${isDark ? 'light' : 'dark'}`]
    return fallback ?? null
  }

  const schemeRows = item.kind === 'scheme' ? buildSchemeInfoRows(item, schemeInfo) : []
  const rawSource = item.source?.trim() ?? ''
  const safeSourceUrl = rawSource ? sanitizeMarketSourceUrl(rawSource) : null

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          {!inDialog && (
            <Link
              href={backHref}
              aria-label="返回在线市场"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-default-200/80 bg-content1 text-default-700 transition-colors hover:bg-content2 hover:text-foreground"
            >
              <IconArrowLeft className="h-4 w-4" aria-hidden="true" />
            </Link>
          )}
          <h1
            className={
              inDialog
                ? 'min-w-0 break-words text-lg font-bold leading-snug text-foreground'
                : 'min-w-0 break-words text-xl font-bold leading-snug text-foreground sm:text-2xl'
            }
          >
            {item.name}
          </h1>
        </div>

        {inDialog && onClose && (
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="-mr-1 -mt-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-default-500 transition-colors hover:bg-content2 hover:text-foreground"
          >
            <IconX className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Theme previews */}
      {item.kind === 'theme' && (
        <div className="flex flex-col gap-3">
          <div className="market-stage rounded-xl border border-default-200/80 p-3 sm:p-3.5">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-default-600">桌面候选框</span>
              <SegmentedSwitch
                label="预览浅深色"
                options={[
                  { id: 'light', label: '浅色' },
                  { id: 'dark', label: '深色' },
                ]}
                value={tone}
                onChange={setTone}
              />
            </div>
            <MarketPreviewImage
              image={isDark ? files['pc-dark'] : files['pc-light']}
              alt={`${item.name} ${isDark ? '深色' : '浅色'}桌面候选框预览`}
              naturalScale
              className="mx-auto block h-auto w-full"
              placeholderClassName="mx-auto aspect-[482/126] w-full max-w-[482px] rounded-lg"
            />
          </div>

          <div className="market-stage rounded-xl border border-default-200/80 p-3 sm:p-3.5">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-default-600">手机键盘</span>
            </div>
            <MarketPreviewImage
              image={isDark ? files['phone-dark'] : files['phone-light']}
              alt={`${item.name} ${isDark ? '深色' : '浅色'}手机键盘预览`}
              naturalScale
              className="mx-auto block h-auto w-full"
              placeholderClassName="mx-auto aspect-[390/288] w-full max-w-[390px] rounded-lg"
            />
          </div>
        </div>
      )}

      {/* Keyboard previews */}
      {item.kind === 'keyboard' && (
        <div className="market-stage rounded-xl border border-default-200/80 p-3 sm:p-3.5">
          {availableLayers.length > 0 && activeLayer && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <SegmentedSwitch
                label="键盘层"
                options={availableLayers}
                value={activeLayer}
                onChange={setSelectedLayer}
              />
              <SegmentedSwitch
                label="预览浅深色"
                options={[
                  { id: 'light', label: '浅色' },
                  { id: 'dark', label: '深色' },
                ]}
                value={tone}
                onChange={setTone}
              />
            </div>
          )}
          <MarketPreviewImage
            image={pickKeyboardImage()}
            alt={`${item.name} 键盘预览`}
            naturalScale
            className="mx-auto block h-auto w-full"
            placeholderClassName="mx-auto aspect-[390/238] w-full max-w-[390px] rounded-lg"
          />
        </div>
      )}

      {/* Scheme details */}
      {item.kind === 'scheme' && (
        <div className="flex flex-col gap-4">
          <div className="surface-panel flex min-w-0 items-center gap-3.5 rounded-xl p-3.5 sm:p-4">
            <span
              aria-hidden="true"
              className="grid h-14 w-14 shrink-0 place-items-center rounded-xl bg-primary/14 text-xl font-bold text-primary select-none"
            >
              {firstDisplayChar(item.name)}
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="break-words text-base font-bold text-foreground">
                {item.name}
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums text-default-500">
                <span className="break-all">{item.author.name}</span>
                <span aria-hidden="true">·</span>
                <span>{dateText}</span>
              </div>
              <div className="flex items-center gap-3 text-xs tabular-nums text-default-500">
                <span className="inline-flex items-center gap-1">
                  <IconDownload className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {formatMarketCount(item.downloadCount)}
                </span>
                <span className="inline-flex items-center gap-1">
                  <IconHeart className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {formatMarketCount(item.likeCount)}
                </span>
              </div>
            </div>
          </div>

          {(item.description || rawSource) && (
            <div className="space-y-1.5">
              {item.description && (
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
                  {item.description}
                </p>
              )}
              {rawSource && (
                <p className="break-all text-xs text-default-500">
                  来源：
                  {safeSourceUrl ? (
                    <a
                      href={safeSourceUrl}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="text-primary hover:underline"
                    >
                      {rawSource}
                    </a>
                  ) : (
                    rawSource
                  )}
                </p>
              )}
            </div>
          )}

          {schemeRows.length > 0 && (
            <section aria-labelledby="scheme-info-heading" className="space-y-2">
              <h2
                id="scheme-info-heading"
                className="text-xs font-semibold text-default-500"
              >
                方案信息
              </h2>
              <div className="surface-panel divide-y divide-default-200/70 rounded-xl px-4">
                {schemeRows.map((row) => (
                  <div
                    key={row.label}
                    className="flex flex-col gap-1 py-3 text-sm sm:flex-row sm:items-start sm:gap-4"
                  >
                    <div className="shrink-0 text-xs text-default-500 sm:w-20 sm:text-sm">
                      {row.label}
                    </div>
                    <div className="min-w-0 flex-1 text-foreground">{row.content}</div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <p className="text-xs text-default-500">{MARKET_SCHEME_COPYRIGHT}</p>
        </div>
      )}

      {/* Meta & Description for Theme / Keyboard */}
      {item.kind !== 'scheme' && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs tabular-nums text-default-500 sm:text-sm">
            <span className="max-w-full break-all">{item.author.name}</span>
            <span>{dateText}</span>
            <span className="inline-flex items-center gap-1">
              <IconDownload className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {formatMarketCount(item.downloadCount)}
            </span>
            <span className="inline-flex items-center gap-1">
              <IconHeart className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {formatMarketCount(item.likeCount)}
            </span>
          </div>

          {item.description && (
            <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
              {item.description}
            </p>
          )}
        </div>
      )}

      {/* Action bar */}
      <div className="flex flex-col gap-2.5 border-t border-default-200/70 pt-3 sm:flex-row sm:items-center sm:justify-end">
        <a
          href={buildMarketInstallUrl(item.id)}
          onClick={handleInstallClick}
          className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground shadow-xs transition-opacity hover:opacity-95 active:scale-[0.98] sm:order-3 sm:w-auto"
        >
          <IconDownload className="h-4 w-4 shrink-0" aria-hidden="true" />
          在 KeyTao 中安装
        </a>

        <button
          type="button"
          onClick={() => void handleCopyLink()}
          className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-content2 px-4 text-sm font-semibold text-foreground transition-colors hover:bg-content3 active:scale-[0.98] sm:order-2 sm:w-auto"
        >
          {copied ? (
            <>
              <IconCheck className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
              已复制
            </>
          ) : (
            <>
              <IconCopy className="h-4 w-4 shrink-0" aria-hidden="true" />
              复制链接
            </>
          )}
        </button>

        <Link
          href="/install"
          className="inline-flex min-h-8 items-center justify-center text-xs font-medium text-primary hover:underline sm:order-1 sm:mr-auto sm:justify-start sm:text-sm"
        >
          还没有 KeyTao？去下载
        </Link>
      </div>
    </div>
  )
}
