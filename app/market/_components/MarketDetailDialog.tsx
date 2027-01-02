'use client'

import { useCallback, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { IconBuildingStore, IconX } from '@tabler/icons-react'
import type { MarketDetailData } from '@/lib/services/marketBrowse'
import { MarketDetailView } from './MarketDetailView'
import { MarketErrorPanel } from './MarketErrorPanel'

interface MarketDetailDialogProps {
  detail: MarketDetailData | null
  error?: string | null
}

export function MarketDetailDialog({ detail, error = null }: MarketDetailDialogProps) {
  const router = useRouter()
  const dialogRef = useRef<HTMLDialogElement | null>(null)
  const closingFromCleanupRef = useRef(false)
  const navigatedBackRef = useRef(false)

  const handleRequestClose = useCallback(() => {
    const dialog = dialogRef.current
    if (dialog && dialog.open) {
      dialog.close()
      return
    }
    if (!navigatedBackRef.current) {
      navigatedBackRef.current = true
      router.back()
    }
  }, [router])

  const handleDialogClose = useCallback(() => {
    if (closingFromCleanupRef.current || navigatedBackRef.current) return
    navigatedBackRef.current = true
    router.back()
  }, [router])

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

  const dialogLabel = detail ? detail.item.name : error ? '在线市场' : '这个作品已下架'

  return (
    <dialog
      ref={dialogRef}
      tabIndex={-1}
      aria-label={dialogLabel}
      onClose={handleDialogClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          handleRequestClose()
        }
      }}
      className="fixed inset-0 m-auto max-h-[min(90dvh,860px)] w-[min(calc(100%-1.5rem),640px)] max-w-none overflow-visible bg-transparent p-0 text-foreground outline-none backdrop:bg-black/45 backdrop:backdrop-blur-[2px] sm:w-[min(calc(100%-3rem),640px)]"
    >
      <div className="relative max-h-[min(90dvh,860px)] w-full overflow-y-auto rounded-2xl border border-default-200/80 bg-content1 p-4 shadow-2xl sm:p-5">
        {detail ? (
          <MarketDetailView
            item={detail.item}
            preview={detail.preview}
            schemeInfo={detail.schemeInfo}
            inDialog
            onClose={handleRequestClose}
          />
        ) : error ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-base font-bold text-foreground">在线市场</span>
              <button
                type="button"
                aria-label="关闭"
                onClick={handleRequestClose}
                className="-mr-1 -mt-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-default-500 transition-colors hover:bg-content2 hover:text-foreground"
              >
                <IconX className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <MarketErrorPanel message={error} onRetry={() => router.refresh()} />
          </div>
        ) : (
          <div className="flex flex-col items-center gap-4 py-8 text-center">
            <button
              type="button"
              aria-label="关闭"
              onClick={handleRequestClose}
              className="absolute right-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-lg text-default-500 transition-colors hover:bg-content2 hover:text-foreground"
            >
              <IconX className="h-4 w-4" aria-hidden="true" />
            </button>
            <IconBuildingStore className="h-10 w-10 text-default-400" aria-hidden="true" />
            <p className="text-base font-bold text-foreground">这个作品已下架</p>
            <button
              type="button"
              onClick={handleRequestClose}
              className="inline-flex h-9 items-center justify-center rounded-xl bg-content2 px-4 text-sm font-semibold text-foreground transition-colors hover:bg-content3"
            >
              关闭
            </button>
          </div>
        )}
      </div>
    </dialog>
  )
}
