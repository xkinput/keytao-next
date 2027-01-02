'use client'

import { useEffect, useRef, useState } from 'react'
import { IconKeyboard } from '@tabler/icons-react'
import type { ResolvedPreviewImage } from '@/lib/services/marketPreviews'

interface MarketPreviewImageProps {
  image?: ResolvedPreviewImage | null
  alt: string
  className?: string
  placeholderClassName?: string
  compact?: boolean
  naturalScale?: boolean
}

export function MarketPreviewImage({
  image,
  alt,
  className = 'block w-full h-auto',
  placeholderClassName = 'aspect-[720/592] w-full',
  compact = false,
  naturalScale = false,
}: MarketPreviewImageProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)

  const imageUrl = image?.url ?? null

  useEffect(() => {
    const img = imgRef.current
    if (!imageUrl || !img) return
    if (img.complete && img.naturalWidth === 0) {
      queueMicrotask(() => setFailedUrl(imageUrl))
    }
  }, [imageUrl])

  if (!image || failedUrl === image.url) {
    return (
      <div
        role="img"
        aria-label={`${alt}，预览图生成中`}
        className={`market-stage flex flex-col items-center justify-center gap-1.5 text-default-500 select-none ${placeholderClassName}`}
      >
        <IconKeyboard
          aria-hidden="true"
          className={compact ? 'h-7 w-7 opacity-70' : 'h-8 w-8 opacity-70'}
        />
        <span className={compact ? 'text-[11px] font-medium' : 'text-xs font-medium'}>
          预览图生成中
        </span>
      </div>
    )
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={imgRef}
      src={image.url}
      width={image.width}
      height={image.height}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFailedUrl(image.url)}
      style={naturalScale ? { maxWidth: `${image.width / 2}px` } : undefined}
      className={className}
    />
  )
}
