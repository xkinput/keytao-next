'use client'

import { useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { getMarketErrorMessageByDigest } from '@/lib/marketInstall'
import { MarketErrorPanel } from '../_components/MarketErrorPanel'

interface MarketItemErrorProps {
  error: Error & { digest?: string }
  reset: () => void
}

export default function MarketItemError({ error, reset }: MarketItemErrorProps) {
  const router = useRouter()
  const [, startTransition] = useTransition()
  const message = getMarketErrorMessageByDigest(error.digest)

  const handleRetry = () => {
    startTransition(() => {
      router.refresh()
      reset()
    })
  }

  return (
    <main className="min-h-dvh pb-16 pt-6 sm:pt-8">
      <div className="app-container max-w-[700px]">
        <MarketErrorPanel message={message} onRetry={handleRetry} />
      </div>
    </main>
  )
}
