'use client'

import Link from 'next/link'
import { IconCode, IconDownload, IconHeart } from '@tabler/icons-react'
import type { PublicMarketListItem } from '@/lib/services/marketBrowse'
import {
  firstDisplayChar,
  formatMarketCount,
  formatSchemeEntryTag,
  formatSchemeVersion,
} from '@/lib/marketInstall'
import { MarketPreviewImage } from './MarketPreviewImage'
import { useMarketInstall } from './MarketInstallProvider'

interface MarketCardProps {
  item: PublicMarketListItem
}

function isPlainPrimaryClick(event: React.MouseEvent): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  )
}

export function MarketCard({ item }: MarketCardProps) {
  const { triggerInstall } = useMarketInstall()
  const detailHref = `/market/${encodeURIComponent(item.id)}`

  const handleOpenDetailClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainPrimaryClick(event)) return
    if (typeof window !== 'undefined' && window.innerWidth < 640) {
      event.preventDefault()
      window.location.assign(detailHref)
    }
  }

  const handleInstallClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainPrimaryClick(event)) return
    event.preventDefault()
    event.stopPropagation()
    triggerInstall({ id: item.id, kind: item.kind })
  }

  if (item.kind === 'scheme') {
    const version = formatSchemeVersion(item.scheme?.version)
    const subtitle = version ? `${item.author.name} · ${version}` : item.author.name
    const schemaCount = item.scheme?.schemaCount ?? 0
    const entryTag = item.scheme ? formatSchemeEntryTag(item.scheme.entryCount) : ''
    const hasScripts = item.scheme?.hasScripts === true

    return (
      <article className="surface-panel interactive-lift flex min-w-0 flex-col justify-between gap-3 rounded-2xl p-3.5 transition-colors hover:border-default-300">
        <Link
          href={detailHref}
          prefetch={false}
          onClick={handleOpenDetailClick}
          className="group flex min-w-0 flex-col gap-2.5 focus-visible:outline-none"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              aria-hidden="true"
              className="grid h-10 w-10 shrink-0 place-items-center rounded-[10px] bg-primary/14 text-base font-bold text-primary select-none"
            >
              {firstDisplayChar(item.name)}
            </span>
            <div className="min-w-0 flex-1">
              <h2
                title={item.name}
                className="truncate text-sm font-semibold leading-snug text-foreground group-hover:text-primary transition-colors"
              >
                {item.name}
              </h2>
              <p title={subtitle} className="truncate text-xs text-default-500">
                {subtitle}
              </p>
            </div>
          </div>

          {(schemaCount > 0 || entryTag || hasScripts) && (
            <div className="flex flex-wrap gap-1.5">
              {schemaCount > 0 && (
                <span className="inline-flex items-center rounded-md bg-content2 px-2 py-0.5 text-xs text-default-600">
                  {schemaCount} 个方案
                </span>
              )}
              {entryTag && (
                <span className="inline-flex items-center rounded-md bg-content2 px-2 py-0.5 text-xs tabular-nums text-default-600">
                  {entryTag}
                </span>
              )}
              {hasScripts && (
                <span className="inline-flex items-center gap-1 rounded-md bg-warning-100 px-2 py-0.5 text-xs font-medium text-warning-700 dark:text-warning">
                  <IconCode className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  脚本
                </span>
              )}
            </div>
          )}
        </Link>

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <div className="flex min-w-0 items-center gap-3 text-xs tabular-nums text-default-500">
            <span className="inline-flex items-center gap-1">
              <IconDownload className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {formatMarketCount(item.downloadCount)}
            </span>
            <span className="inline-flex items-center gap-1">
              <IconHeart className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {formatMarketCount(item.likeCount)}
            </span>
          </div>

          <a
            href={detailHref}
            onClick={handleInstallClick}
            className="inline-flex h-8 shrink-0 items-center justify-center rounded-lg bg-content2 px-3.5 text-xs font-semibold text-foreground transition-colors hover:bg-content3 active:scale-[0.98]"
          >
            安装
          </a>
        </div>
      </article>
    )
  }

  const isTheme = item.kind === 'theme'
  const cardImage = item.preview?.files.card ?? null

  return (
    <article className="surface-panel interactive-lift flex min-w-0 flex-col justify-between overflow-hidden rounded-2xl transition-colors hover:border-default-300">
      <Link
        href={detailHref}
        prefetch={false}
        onClick={handleOpenDetailClick}
        className="group flex min-w-0 flex-col focus-visible:outline-none"
      >
        <div
          className={`relative w-full overflow-hidden border-b border-default-200/70 ${
            isTheme ? 'aspect-[720/592] bg-content2/50' : 'market-stage aspect-[720/468]'
          }`}
        >
          <MarketPreviewImage
            image={cardImage}
            alt={`${item.name} 预览`}
            className={
              isTheme
                ? 'block h-full w-full object-cover'
                : 'block h-full w-full object-contain p-2'
            }
            placeholderClassName="h-full w-full"
            compact
          />
        </div>

        <div className="flex min-w-0 flex-col gap-0.5 px-3 pb-2 pt-2.5 sm:px-3.5 sm:pt-3">
          <h2
            title={item.name}
            className="truncate text-sm font-semibold leading-snug text-foreground group-hover:text-primary transition-colors"
          >
            {item.name}
          </h2>
          <p title={item.author.name} className="truncate text-xs text-default-500">
            {item.author.name}
          </p>
          <div className="mt-1 flex items-center gap-3 text-xs tabular-nums text-default-500">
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
      </Link>

      <div className="px-3 pb-3 pt-1 sm:px-3.5 sm:pb-3.5">
        <a
          href={detailHref}
          onClick={handleInstallClick}
          className="inline-flex h-9 w-full items-center justify-center rounded-xl bg-content2 px-3 text-sm font-semibold text-foreground transition-colors hover:bg-content3 active:scale-[0.98]"
        >
          安装
        </a>
      </div>
    </article>
  )
}
