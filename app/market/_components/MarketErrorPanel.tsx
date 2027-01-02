'use client'

import { IconRefresh } from '@tabler/icons-react'

interface MarketErrorPanelProps {
  message: string
  onRetry: () => void
  className?: string
}

export function MarketErrorPanel({
  message,
  onRetry,
  className = '',
}: MarketErrorPanelProps) {
  return (
    <div
      role="alert"
      className={`surface-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl border-danger/30 bg-danger-50/70 px-4 py-3.5 text-sm text-danger-700 dark:text-danger ${className}`}
    >
      <span>{message}</span>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-default-200 bg-content1 px-3 text-xs font-semibold text-foreground transition-colors hover:bg-content2"
      >
        <IconRefresh className="h-3.5 w-3.5" aria-hidden="true" />
        重试
      </button>
    </div>
  )
}
