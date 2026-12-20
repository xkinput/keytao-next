'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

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
          'before-interactive-callback'?: () => void
          'after-interactive-callback'?: () => void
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
const LOAD_TIMEOUT_MS = 10_000

type WidgetStatus = 'loading' | 'ready' | 'timeout' | 'error'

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
  const [status, setStatus] = useState<WidgetStatus>('loading')
  const [reloadNonce, setReloadNonce] = useState(0)

  const handleRetry = useCallback(() => {
    onTokenRef.current(null)
    setStatus('loading')
    setReloadNonce(n => n + 1)
  }, [])

  useEffect(() => {
    if (!siteKey) return
    let cancelled = false
    let observer: MutationObserver | null = null
    let readyFallbackTimer: number | null = null
    let loadTimeoutTimer: number | null = null

    setStatus('loading')

    const clearTimers = () => {
      if (readyFallbackTimer !== null) {
        window.clearTimeout(readyFallbackTimer)
        readyFallbackTimer = null
      }
      if (loadTimeoutTimer !== null) {
        window.clearTimeout(loadTimeoutTimer)
        loadTimeoutTimer = null
      }
      if (observer) {
        observer.disconnect()
        observer = null
      }
    }

    const markReady = () => {
      if (cancelled) return
      clearTimers()
      setStatus('ready')
    }

    const markFailed = (nextStatus: 'error' | 'timeout') => {
      if (cancelled) return
      clearTimers()
      setStatus(prev => (nextStatus === 'timeout' && prev === 'ready' ? prev : nextStatus))
    }

    loadTimeoutTimer = window.setTimeout(() => {
      markFailed('timeout')
    }, LOAD_TIMEOUT_MS)

    function mountWidget() {
      if (cancelled || !containerRef.current || !window.turnstile) return
      const container = containerRef.current
      if (widgetIdRef.current && window.turnstile.remove) {
        window.turnstile.remove(widgetIdRef.current)
        widgetIdRef.current = null
      }

      const attachIframeReady = () => {
        const iframe = container.querySelector('iframe')
        if (!iframe) return false
        iframe.addEventListener('load', markReady, { once: true })
        // Fallback in case the iframe finished loading before the listener attached.
        readyFallbackTimer = window.setTimeout(markReady, 400)
        return true
      }

      observer = new MutationObserver(() => {
        if (attachIframeReady() && observer) {
          observer.disconnect()
          observer = null
        }
      })
      observer.observe(container, { childList: true, subtree: true })

      try {
        widgetIdRef.current = window.turnstile.render(container, {
          sitekey: siteKey,
          theme: 'auto',
          callback: token => {
            markReady()
            onTokenRef.current(token)
          },
          'before-interactive-callback': () => markReady(),
          'after-interactive-callback': () => markReady(),
          'expired-callback': () => onTokenRef.current(null),
          'error-callback': () => {
            onTokenRef.current(null)
            markFailed('error')
          },
        })
        if (attachIframeReady() && observer) {
          observer.disconnect()
          observer = null
        }
      } catch {
        markFailed('error')
      }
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
      if (existing && (reloadNonce > 0 || existing.dataset.failed === '1')) {
        existing.remove()
      }
      if (!document.getElementById(SCRIPT_ID)) {
        const script = document.createElement('script')
        script.id = SCRIPT_ID
        script.src = SCRIPT_SRC
        script.async = true
        script.defer = true
        script.onerror = () => {
          script.dataset.failed = '1'
          script.remove()
          markFailed('error')
        }
        document.head.appendChild(script)
      }
    }

    return () => {
      cancelled = true
      clearTimers()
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
    if (!resetNonce) return
    onTokenRef.current(null)
    if (widgetIdRef.current && window.turnstile?.reset) {
      window.turnstile.reset(widgetIdRef.current)
    } else {
      setStatus('loading')
      setReloadNonce(n => n + 1)
    }
  }, [resetNonce])

  if (!siteKey) return null

  return (
    <div className="flex w-full flex-col items-center gap-1.5">
      <div className="relative flex min-h-[65px] w-full max-w-[300px] items-center justify-center">
        <div
          ref={containerRef}
          className={`flex min-h-[65px] w-full items-center justify-center transition-opacity duration-200 ${
            status === 'ready' ? 'opacity-100' : 'opacity-0'
          }`}
        />
        {status !== 'ready' && (
          <div
            role="status"
            aria-live="polite"
            className="absolute inset-0 flex items-center justify-center gap-2.5 rounded-lg border border-default-200 bg-default-100/60 px-3 text-xs text-default-500"
          >
            {status === 'loading' ? (
              <>
                <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-default-300 border-t-primary" />
                <span>正在加载安全验证…</span>
              </>
            ) : (
              <div className="flex flex-col items-center gap-1 text-center">
                <span className="text-warning-600 dark:text-warning-400">
                  {status === 'timeout' ? '安全验证加载超时，请检查网络' : '安全验证加载失败'}
                </span>
                <button
                  type="button"
                  onClick={handleRetry}
                  className="font-medium text-primary hover:underline"
                >
                  点击重试
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
