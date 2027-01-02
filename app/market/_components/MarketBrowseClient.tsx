'use client'

import { useCallback, useEffect, useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  IconCheck,
  IconChevronDown,
  IconKeyboard,
  IconPalette,
  IconSearch,
  IconX,
} from '@tabler/icons-react'
import { Dropdown, DropdownItem, DropdownMenu, DropdownTrigger } from '@/lib/heroui-compat'
import type { MarketSort } from '@/lib/services/market'
import type { PublicMarketListItem } from '@/lib/services/marketBrowse'
import {
  buildMarketListHref,
  MARKET_KIND_LABELS,
  MARKET_SORT_LABELS,
  type MarketKind,
} from '@/lib/marketInstall'
import { loadMoreMarketItemsAction } from '../actions'
import { MarketCard } from './MarketCard'
import { MarketErrorPanel } from './MarketErrorPanel'

interface MarketBrowseClientProps {
  kind: MarketKind
  sort: MarketSort
  q: string
  initialItems: PublicMarketListItem[]
  initialNextCursor: string | null
  initialError: string | null
}

const KIND_TABS: readonly { id: MarketKind; label: string }[] = [
  { id: 'theme', label: '主题' },
  { id: 'scheme', label: '方案' },
  { id: 'keyboard', label: '键盘' },
]

const SORT_OPTIONS: readonly { id: MarketSort; label: string }[] = [
  { id: 'downloads', label: '下载最多' },
  { id: 'newest', label: '最新' },
  { id: 'likes', label: '喜欢最多' },
]

function MarketCardSkeleton({ kind }: { kind: MarketKind }) {
  if (kind === 'scheme') {
    return (
      <div
        aria-hidden="true"
        className="surface-panel animate-pulse flex flex-col gap-3 rounded-2xl p-3.5"
      >
        <div className="flex items-center gap-2.5">
          <div className="h-10 w-10 shrink-0 rounded-[10px] bg-content2" />
          <div className="flex-1 space-y-1.5">
            <div className="h-3.5 w-3/4 rounded bg-content2" />
            <div className="h-3 w-1/2 rounded bg-content2" />
          </div>
        </div>
        <div className="flex gap-1.5">
          <div className="h-5 w-14 rounded-md bg-content2" />
          <div className="h-5 w-16 rounded-md bg-content2" />
        </div>
        <div className="flex items-center justify-between pt-0.5">
          <div className="h-3.5 w-20 rounded bg-content2" />
          <div className="h-8 w-14 rounded-lg bg-content2" />
        </div>
      </div>
    )
  }

  return (
    <div
      aria-hidden="true"
      className="surface-panel animate-pulse overflow-hidden rounded-2xl"
    >
      <div className={kind === 'theme' ? 'aspect-[720/592] bg-content2' : 'aspect-[720/468] bg-content2'} />
      <div className="space-y-2 p-3.5">
        <div className="h-4 w-2/3 rounded bg-content2" />
        <div className="h-3 w-1/3 rounded bg-content2" />
        <div className="h-3 w-1/2 rounded bg-content2" />
        <div className="mt-2 h-9 w-full rounded-xl bg-content2" />
      </div>
    </div>
  )
}

function MarketItemsGrid({
  kind,
  sort,
  q,
  initialItems,
  initialNextCursor,
}: {
  kind: MarketKind
  sort: MarketSort
  q: string
  initialItems: PublicMarketListItem[]
  initialNextCursor: string | null
}) {
  const [extraItems, setExtraItems] = useState<PublicMarketListItem[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(initialNextCursor)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
  const loadingRef = useRef(false)
  const sentinelRef = useRef<HTMLDivElement | null>(null)

  const items = extraItems.length > 0 ? [...initialItems, ...extraItems] : initialItems

  const loadMore = useCallback(async () => {
    if (loadingRef.current || !nextCursor) return
    loadingRef.current = true
    setLoadingMore(true)
    setLoadMoreError(null)
    try {
      const result = await loadMoreMarketItemsAction({
        kind,
        sort,
        q,
        cursor: nextCursor,
      })
      if (result.error || !result.data) {
        setLoadMoreError(result.error ?? '市场服务暂时不可用，请稍后重试')
        return
      }
      setExtraItems((prev) => {
        const seen = new Set([
          ...initialItems.map((i) => i.id),
          ...prev.map((i) => i.id),
        ])
        const fresh = result.data!.items.filter((i) => !seen.has(i.id))
        return fresh.length > 0 ? [...prev, ...fresh] : prev
      })
      setNextCursor(result.data.nextCursor)
    } catch {
      setLoadMoreError('市场服务暂时不可用，请稍后重试')
    } finally {
      loadingRef.current = false
      setLoadingMore(false)
    }
  }, [initialItems, kind, nextCursor, q, sort])

  useEffect(() => {
    const node = sentinelRef.current
    if (!node || !nextCursor || loadMoreError) return
    if (typeof IntersectionObserver === 'undefined') return

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void loadMore()
        }
      },
      { rootMargin: '240px 0px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [loadMore, loadMoreError, nextCursor])

  const gridClass =
    kind === 'scheme'
      ? 'grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4'
      : 'grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5'

  return (
    <>
      <div className={gridClass}>
        {items.map((item) => (
          <MarketCard key={item.id} item={item} />
        ))}
        {loadingMore &&
          Array.from({ length: 4 }, (_, idx) => (
            <MarketCardSkeleton key={`more-skeleton-${idx}`} kind={kind} />
          ))}
      </div>

      {loadMoreError && (
        <MarketErrorPanel
          message={loadMoreError}
          onRetry={() => void loadMore()}
          className="mt-5 py-3"
        />
      )}

      {nextCursor && !loadMoreError && (
        <div ref={sentinelRef} className="mt-6 flex justify-center">
          {!loadingMore && (
            <button
              type="button"
              onClick={() => void loadMore()}
              className="inline-flex h-9 items-center justify-center rounded-xl border border-default-200 bg-content1 px-5 text-sm font-medium text-default-700 transition-colors hover:bg-content2 hover:text-foreground"
            >
              加载更多
            </button>
          )}
        </div>
      )}
    </>
  )
}

export function MarketBrowseClient({
  kind,
  sort,
  q,
  initialItems,
  initialNextCursor,
  initialError,
}: MarketBrowseClientProps) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [searchInput, setSearchInput] = useState(q)
  const [prevUrlQuery, setPrevUrlQuery] = useState(q)
  const debounceRef = useRef<number | null>(null)

  if (q !== prevUrlQuery) {
    setPrevUrlQuery(q)
    setSearchInput(q)
  }

  useEffect(() => {
    return () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current)
      }
    }
  }, [])

  const navigateWith = useCallback(
    (next: { kind?: MarketKind; sort?: MarketSort; q?: string }, replace = false) => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
      const href = buildMarketListHref({
        kind: next.kind ?? kind,
        sort: next.sort ?? sort,
        q: next.q ?? q,
      })
      startTransition(() => {
        if (replace) {
          router.replace(href, { scroll: false })
        } else {
          router.push(href, { scroll: false })
        }
      })
    },
    [kind, q, router, sort],
  )

  const handleSearchChange = (value: string) => {
    const limited = Array.from(value).slice(0, 64).join('')
    setSearchInput(limited)
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current)
    }
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = null
      const trimmed = limited.trim()
      if (trimmed !== q) {
        navigateWith({ q: trimmed }, q.length > 0 && trimmed.length > 0)
      }
    }, 300)
  }

  const handleSearchSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = searchInput.trim()
    navigateWith({ q: trimmed }, false)
  }

  const handleClearSearch = () => {
    setSearchInput('')
    if (q !== '') {
      navigateWith({ q: '' }, false)
    }
  }

  const filterKey = `${kind}|${sort}|${q}`
  const kindLabel = MARKET_KIND_LABELS[kind]

  return (
    <main className="min-h-dvh pb-16 pt-6 sm:pt-8">
      <div className="app-container space-y-5">
        <header>
          <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
            在线市场
          </h1>
        </header>

        {/* Controls Bar */}
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-3">
          {/* Kind Tabs */}
          <div
            role="tablist"
            aria-label="浏览类型"
            className="grid w-full grid-cols-3 rounded-xl border border-default-200/80 bg-content2/80 p-1 sm:inline-flex sm:w-auto"
          >
            {KIND_TABS.map((tab) => {
              const active = tab.id === kind
              return (
                <Link
                  key={tab.id}
                  href={buildMarketListHref({ kind: tab.id, sort, q })}
                  scroll={false}
                  role="tab"
                  aria-selected={active}
                  className={`rounded-lg px-4 py-1.5 text-center text-sm font-semibold transition-colors ${
                    active
                      ? 'bg-content1 text-foreground shadow-xs'
                      : 'text-default-600 hover:text-foreground'
                  }`}
                >
                  {tab.label}
                </Link>
              )
            })}
          </div>

          {/* Search + Sort */}
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:justify-end">
            <form
              method="get"
              action="/market"
              onSubmit={handleSearchSubmit}
              className="relative flex min-w-0 flex-1 sm:max-w-[260px]"
            >
              {kind !== 'theme' && <input type="hidden" name="kind" value={kind} />}
              {sort !== 'downloads' && <input type="hidden" name="sort" value={sort} />}
              <IconSearch
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-default-400"
              />
              <input
                type="search"
                name="q"
                value={searchInput}
                onChange={(e) => handleSearchChange(e.target.value)}
                placeholder="按名称搜索"
                aria-label="按名称搜索"
                maxLength={64}
                className="h-9 w-full min-w-0 rounded-xl border border-default-200/90 bg-content1 pl-9 pr-8 text-sm text-foreground placeholder:text-default-400 transition-colors focus:border-primary focus:outline-none [&::-webkit-search-cancel-button]:hidden"
              />
              {searchInput.length > 0 && (
                <button
                  type="button"
                  aria-label="清除搜索"
                  onClick={handleClearSearch}
                  className="absolute right-1.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-default-400 transition-colors hover:bg-content2 hover:text-foreground"
                >
                  <IconX className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </form>

            <Dropdown>
              <DropdownTrigger>
                <button
                  type="button"
                  aria-label={`排序：${MARKET_SORT_LABELS[sort]}`}
                  className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-default-200/90 bg-content1 px-3 text-sm font-medium text-foreground transition-colors hover:bg-content2 whitespace-nowrap"
                >
                  <span>{MARKET_SORT_LABELS[sort]}</span>
                  <IconChevronDown
                    className="h-4 w-4 shrink-0 text-default-500"
                    aria-hidden="true"
                  />
                </button>
              </DropdownTrigger>
              <DropdownMenu
                aria-label="排序方式"
                className="min-w-32"
                onAction={(key) => {
                  const nextSort = key as MarketSort
                  if (nextSort !== sort) {
                    navigateWith({ sort: nextSort })
                  }
                }}
              >
                {SORT_OPTIONS.map((opt) => (
                  <DropdownItem
                    key={opt.id}
                    textValue={opt.label}
                    className={
                      opt.id === sort
                        ? 'rounded-lg bg-content2 font-semibold text-foreground'
                        : 'rounded-lg text-default-700'
                    }
                  >
                    <span className="flex items-center justify-between gap-3">
                      <span>{opt.label}</span>
                      {opt.id === sort && (
                        <IconCheck className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                      )}
                    </span>
                  </DropdownItem>
                ))}
              </DropdownMenu>
            </Dropdown>
          </div>
        </div>

        {/* Content */}
        <div className={isPending ? 'opacity-65 transition-opacity' : 'transition-opacity'}>
          {initialError ? (
            <MarketErrorPanel message={initialError} onRetry={() => router.refresh()} />
          ) : initialItems.length === 0 ? (
            <div className="surface-panel flex flex-col items-center justify-center gap-3 rounded-2xl px-6 py-16 text-center">
              {q ? (
                <>
                  <IconSearch className="h-9 w-9 text-default-400" aria-hidden="true" />
                  <p className="max-w-full break-words text-sm font-medium text-foreground">
                    没有找到与「{q}」相关的{kindLabel}
                  </p>
                  <button
                    type="button"
                    onClick={handleClearSearch}
                    className="inline-flex h-9 items-center justify-center rounded-xl bg-content2 px-4 text-sm font-semibold text-foreground transition-colors hover:bg-content3"
                  >
                    清除搜索
                  </button>
                </>
              ) : (
                <>
                  {kind === 'theme' ? (
                    <IconPalette className="h-9 w-9 text-default-400" aria-hidden="true" />
                  ) : (
                    <IconKeyboard className="h-9 w-9 text-default-400" aria-hidden="true" />
                  )}
                  <p className="text-sm font-medium text-foreground">
                    还没有分享的{kindLabel}
                  </p>
                </>
              )}
            </div>
          ) : (
            <MarketItemsGrid
              key={filterKey}
              kind={kind}
              sort={sort}
              q={q}
              initialItems={initialItems}
              initialNextCursor={initialNextCursor}
            />
          )}
        </div>
      </div>
    </main>
  )
}
