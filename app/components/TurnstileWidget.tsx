'use client'

import { useEffect, useRef, useState } from 'react'

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string
          theme?: 'auto' | 'light' | 'dark'
          callback?: (token: string) => void
          'expired-callback'?: () => void
          'error-callback'?: () => void
        },
      ) => string
      remove?: (widgetId: string) => void
      reset?: (widgetId: string) => void
    }
    __keytaoTurnstileCallbacks?: Array<() => void>
    __keytaoTurnstileOnLoad?: () => void
  }
}

const SCRIPT_ID = 'cf-turnstile-script'
const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__keytaoTurnstileOnLoad'

export function TurnstileWidget({
  siteKey,
  onToken,
  resetNonce = 0,
}: {
  siteKey: string
  onToken: (token: string | null) => void
  resetNonce?: number
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const widgetIdRef = useRef<string | null>(null)
  const onTokenRef = useRef(onToken)
  onTokenRef.current = onToken
  const [loadError, setLoadError] = useState(false)
  const [reloadNonce, setReloadNonce] = useState(0)

  useEffect(() => {
    if (!siteKey) return
    let cancelled = false
    setLoadError(false)

    function mountWidget() {
      if (cancelled || !containerRef.current || !window.turnstile) return
      if (widgetIdRef.current && window.turnstile.remove) {
        window.turnstile.remove(widgetIdRef.current)
        widgetIdRef.current = null
      }
      widgetIdRef.current = window.turnstile.render(containerRef.current, {
        sitekey: siteKey,
        theme: 'auto',
        callback: token => onTokenRef.current(token),
        'expired-callback': () => onTokenRef.current(null),
        'error-callback': () => {
          onTokenRef.current(null)
          if (!cancelled) setLoadError(true)
        },
      })
    }

    if (window.turnstile) {
      mountWidget()
    } else {
      window.__keytaoTurnstileCallbacks ??= []
      window.__keytaoTurnstileCallbacks.push(mountWidget)
      window.__keytaoTurnstileOnLoad = () => {
        const queue = window.__keytaoTurnstileCallbacks ?? []
        window.__keytaoTurnstileCallbacks = []
        queue.forEach(fn => fn())
      }

      const existing = document.getElementById(SCRIPT_ID) as HTMLScriptElement | null
      if (existing && reloadNonce > 0) {
        existing.remove()
      }
      if (!document.getElementById(SCRIPT_ID)) {
        const script = document.createElement('script')
        script.id = SCRIPT_ID
        script.src = SCRIPT_SRC
        script.async = true
        script.defer = true
        script.crossOrigin = 'anonymous'
        script.onerror = () => {
          if (!cancelled) setLoadError(true)
        }
        document.head.appendChild(script)
      }
    }

    return () => {
      cancelled = true
      if (window.__keytaoTurnstileCallbacks) {
        window.__keytaoTurnstileCallbacks = window.__keytaoTurnstileCallbacks.filter(fn => fn !== mountWidget)
      }
      if (widgetIdRef.current && window.turnstile?.remove) {
        window.turnstile.remove(widgetIdRef.current)
        widgetIdRef.current = null
      }
    }
  }, [siteKey, reloadNonce])

  useEffect(() => {
    if (!resetNonce || !widgetIdRef.current || !window.turnstile?.reset) return
    onTokenRef.current(null)
    window.turnstile.reset(widgetIdRef.current)
  }, [resetNonce])

  if (!siteKey) return null

  return (
    <div className="flex flex-col items-center gap-1.5">
      <div ref={containerRef} className="flex min-h-[65px] items-center justify-center" />
      {loadError && (
        <button
          type="button"
          onClick={() => setReloadNonce(n => n + 1)}
          className="text-xs text-primary hover:underline"
        >
          人机安全验证加载失败，点击重试
        </button>
      )}
    </div>
  )
}
