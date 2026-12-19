'use client'

import { useEffect, useState } from 'react'
import QRCode from 'qrcode'

interface QrCodeBoxProps {
  value: string
  size?: number
  alt?: string
  className?: string
}

export function QrCodeBox({ value, size = 192, alt = '支付二维码', className = '' }: QrCodeBoxProps) {
  const [dataUrl, setDataUrl] = useState<string>('')
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    setFailed(false)
    if (!value) {
      setDataUrl('')
      return
    }
    QRCode.toDataURL(value, {
      width: size * 2,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#111827', light: '#FFFFFF' },
    })
      .then(url => {
        if (!cancelled) setDataUrl(url)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => { cancelled = true }
  }, [value, size])

  if (failed || !value) {
    return (
      <div
        style={{ width: size, height: size }}
        className={`flex items-center justify-center rounded-xl border border-default-200 bg-white p-3 text-center text-xs text-default-500 ${className}`}
      >
        二维码生成失败，请刷新重试
      </div>
    )
  }

  return (
    <div
      style={{ width: size, height: size }}
      className={`inline-flex items-center justify-center overflow-hidden rounded-xl border border-default-200 bg-white p-2 shadow-sm ${className}`}
    >
      {dataUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={dataUrl} alt={alt} width={size} height={size} className="h-full w-full object-contain" />
      ) : (
        <span className="text-xs text-default-400">正在生成二维码…</span>
      )}
    </div>
  )
}
