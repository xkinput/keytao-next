'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import Link from 'next/link'
import { IconCheck, IconCopy, IconX } from '@tabler/icons-react'
import {
  getInstallFallbackCopy,
  MARKET_INSTALL_FALLBACK_DELAY_MS,
  resolveMarketInstallAction,
  shouldShowInstallFallback,
  type MarketKind,
} from '@/lib/marketInstall'

export interface InstallTarget {
  id: string
  kind: MarketKind
}

interface MarketInstallContextValue {
  triggerInstall: (target: InstallTarget) => void
  showNotOpenedSheet: (target: InstallTarget) => void
}

const MarketInstallContext = createContext<MarketInstallContextValue | null>(null)

export function useMarketInstall(): MarketInstallContextValue {
  const ctx = useContext(MarketInstallContext)
  if (!ctx) {
    throw new Error('useMarketInstall must be used inside MarketInstallProvider')
  }
  return ctx
}

type SheetState =
  | { mode: 'not_opened'; target: InstallTarget }
  | { mode: 'in_app_blocked'; target: InstallTarget }

function InstallSheetDialog({
  sheet,
  copied,
  onCopyLink,
  onRetry,
  onClose,
}: {
  sheet: SheetState
  copied: boolean
  onCopyLink: () => void
  onRetry: () => void
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement | null>(null)
  const closingFromCleanupRef = useRef(false)

  const handleRequestClose = useCallback(() => {
    const dialog = dialogRef.current
    if (dialog && dialog.open) {
      dialog.close()
      return
    }
    onClose()
  }, [onClose])

  const handleDialogClose = useCallback(() => {
    if (closingFromCleanupRef.current) return
    onClose()
  }, [onClose])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    closingFromCleanupRef.current = false
    if (!dialog.open) {
      dialog.showModal()
      dialog.focus({ preventScroll: true })
    }
    return () => {
      if (dialog.open) {
        closingFromCleanupRef.current = true
        dialog.close()
      }
    }
  }, [])

  return (
    <dialog
      ref={dialogRef}
      tabIndex={-1}
      aria-labelledby="market-install-dialog-title"
      onClose={handleDialogClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          handleRequestClose()
        }
      }}
      className="fixed inset-x-0 bottom-0 top-auto m-0 max-h-[90dvh] w-full max-w-none overflow-visible bg-transparent p-0 text-foreground outline-none backdrop:bg-black/45 backdrop:backdrop-blur-[2px] sm:inset-0 sm:m-auto sm:w-[min(calc(100%-2rem),24rem)]"
    >
      <div className="w-full rounded-t-2xl border border-default-200/80 bg-content1 p-5 pb-6 shadow-2xl sm:rounded-2xl sm:pb-5">
        <div className="flex items-start justify-between gap-3">
          <h2
            id="market-install-dialog-title"
            className="text-base font-bold text-foreground"
          >
            {sheet.mode === 'in_app_blocked'
              ? '请在浏览器中打开这个页面'
              : '没有打开 KeyTao？'}
          </h2>
          <button
            type="button"
            aria-label="关闭"
            onClick={handleRequestClose}
            className="-mr-1 -mt-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-default-500 transition-colors hover:bg-content2 hover:text-foreground"
          >
            <IconX className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {sheet.mode === 'in_app_blocked' ? (
          <div className="mt-4 flex flex-col gap-2">
            <button
              type="button"
              onClick={onCopyLink}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-95 active:scale-[0.99]"
            >
              {copied ? (
                <>
                  <IconCheck className="h-4 w-4" aria-hidden="true" />
                  已复制
                </>
              ) : (
                <>
                  <IconCopy className="h-4 w-4" aria-hidden="true" />
                  复制链接
                </>
              )}
            </button>
          </div>
        ) : (
          <>
            <p className="mt-1.5 text-sm leading-relaxed text-default-600">
              {getInstallFallbackCopy(sheet.target.kind)}
            </p>
            <div className="mt-4 flex flex-col gap-2">
              <Link
                href="/install"
                onClick={handleRequestClose}
                className="inline-flex h-10 w-full items-center justify-center rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-95 active:scale-[0.99]"
              >
                去下载 KeyTao
              </Link>
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex h-10 w-full items-center justify-center rounded-xl bg-content2 px-4 text-sm font-semibold text-foreground transition-colors hover:bg-content3 active:scale-[0.99]"
              >
                再试一次
              </button>
            </div>
          </>
        )}
      </div>
    </dialog>
  )
}

export function MarketInstallProvider({ children }: { children: ReactNode }) {
  const [sheet, setSheet] = useState<SheetState | null>(null)
  const [copied, setCopied] = useState(false)
  const cleanupRef = useRef<(() => void) | null>(null)

  const clearPendingCheck = useCallback(() => {
    if (cleanupRef.current) {
      cleanupRef.current()
      cleanupRef.current = null
    }
  }, [])

  useEffect(() => {
    return () => {
      clearPendingCheck()
    }
  }, [clearPendingCheck])

  const showNotOpenedSheet = useCallback(
    (target: InstallTarget) => {
      clearPendingCheck()
      setCopied(false)
      setSheet({ mode: 'not_opened', target })
    },
    [clearPendingCheck],
  )

  const triggerInstall = useCallback(
    (target: InstallTarget) => {
      clearPendingCheck()
      setCopied(false)

      const action = resolveMarketInstallAction(
        window.navigator.userAgent || '',
        target.id,
        window.location.origin,
      )
      if (action.kind === 'in_app_blocked') {
        setSheet({ mode: 'in_app_blocked', target })
        return
      }

      setSheet(null)

      if (action.kind === 'intent') {
        window.location.href = action.url
        return
      }

      let pageHiddenDuringWait = false
      let blurredDuringWait = false

      const onVisibilityChange = () => {
        if (document.hidden) pageHiddenDuringWait = true
      }
      const onPageHide = () => {
        pageHiddenDuringWait = true
      }
      const onBlur = () => {
        blurredDuringWait = true
      }

      document.addEventListener('visibilitychange', onVisibilityChange)
      window.addEventListener('pagehide', onPageHide)
      window.addEventListener('blur', onBlur)

      const timer = window.setTimeout(() => {
        cleanup()
        const shouldShow = shouldShowInstallFallback({
          hidden: document.hidden,
          blurred: !document.hasFocus(),
          pageHiddenDuringWait,
          blurredDuringWait,
        })
        if (shouldShow) {
          setSheet({ mode: 'not_opened', target })
        }
      }, MARKET_INSTALL_FALLBACK_DELAY_MS)

      const cleanup = () => {
        window.clearTimeout(timer)
        document.removeEventListener('visibilitychange', onVisibilityChange)
        window.removeEventListener('pagehide', onPageHide)
        window.removeEventListener('blur', onBlur)
        if (cleanupRef.current === cleanup) {
          cleanupRef.current = null
        }
      }

      cleanupRef.current = cleanup
      if (action.kind === 'top_level') {
        window.location.href = action.url
      } else {
        const iframe = document.createElement('iframe')
        iframe.style.display = 'none'
        iframe.setAttribute('aria-hidden', 'true')
        iframe.src = action.url
        document.body.appendChild(iframe)
        window.setTimeout(() => {
          iframe.remove()
        }, 1000)
      }
    },
    [clearPendingCheck],
  )

  const handleCopyItemLink = useCallback(async () => {
    if (!sheet) return
    const url = `${window.location.origin}/market/${encodeURIComponent(sheet.target.id)}`
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Ignore clipboard failures
    }
  }, [sheet])

  const closeSheet = useCallback(() => {
    setSheet(null)
    setCopied(false)
  }, [])

  return (
    <MarketInstallContext.Provider value={{ triggerInstall, showNotOpenedSheet }}>
      {children}
      {sheet && (
        <InstallSheetDialog
          key={`${sheet.mode}:${sheet.target.id}`}
          sheet={sheet}
          copied={copied}
          onCopyLink={() => void handleCopyItemLink()}
          onRetry={() => triggerInstall(sheet.target)}
          onClose={closeSheet}
        />
      )}
    </MarketInstallContext.Provider>
  )
}
