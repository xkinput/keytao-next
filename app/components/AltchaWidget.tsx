'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { solveChallenge } from 'altcha-lib/v1'
import type { Challenge } from 'altcha-lib/v1/types'
import { IconAlertTriangle, IconCheck, IconRefresh, IconShieldCheck } from '@tabler/icons-react'

type WidgetStatus = 'verifying' | 'verified' | 'expired' | 'error'

const FETCH_TIMEOUT_MS = 10_000
const EXPIRY_SAFETY_MARGIN_MS = 20_000

function parseExpiresMs(salt: string): number | null {
  const query = salt.split('?')[1]
  if (!query) return null
  const raw = new URLSearchParams(query).get('expires')
  if (!raw || !/^\d+$/.test(raw)) return null
  return Number(raw) * 1000
}

export function AltchaWidget({
  onPayload,
  resetNonce = 0,
}: {
  onPayload: (payload: string | null) => void
  resetNonce?: number
}) {
  const onPayloadRef = useRef(onPayload)
  onPayloadRef.current = onPayload
  const [status, setStatus] = useState<WidgetStatus>('verifying')
  const [errorDetail, setErrorDetail] = useState<string>('')
  const [attempt, setAttempt] = useState(0)

  const handleRetry = useCallback(() => {
    onPayloadRef.current(null)
    setErrorDetail('')
    setStatus('verifying')
    setAttempt(n => n + 1)
  }, [])

  useEffect(() => {
    let cancelled = false
    const fetchController = new AbortController()
    let solveController: AbortController | null = null
    let fetchTimeoutId: number | null = null
    let expiryTimeoutId: number | null = null

    const clearTimers = () => {
      if (fetchTimeoutId !== null) {
        window.clearTimeout(fetchTimeoutId)
        fetchTimeoutId = null
      }
      if (expiryTimeoutId !== null) {
        window.clearTimeout(expiryTimeoutId)
        expiryTimeoutId = null
      }
    }

    onPayloadRef.current(null)
    setErrorDetail('')
    setStatus('verifying')

    async function run() {
      if (typeof window === 'undefined' || !window.crypto?.subtle) {
        if (!cancelled) {
          setErrorDetail('当前环境不支持安全验证，请使用 HTTPS 访问')
          setStatus('error')
        }
        return
      }

      fetchTimeoutId = window.setTimeout(() => fetchController.abort(), FETCH_TIMEOUT_MS)

      try {
        const res = await fetch('/api/captcha/challenge', {
          method: 'GET',
          cache: 'no-store',
          signal: fetchController.signal,
        })
        if (fetchTimeoutId !== null) {
          window.clearTimeout(fetchTimeoutId)
          fetchTimeoutId = null
        }

        if (!res.ok) {
          const data = await res.json().catch(() => null) as { error?: string } | null
          throw new Error(data?.error || '安全验证初始化失败')
        }

        const challenge = await res.json() as Challenge
        if (cancelled) return

        const { promise, controller } = solveChallenge(
          challenge.challenge,
          challenge.salt,
          challenge.algorithm,
          challenge.maxnumber ?? 100_000,
        )
        solveController = controller

        const solution = await promise
        if (cancelled) return
        if (!solution) {
          throw new Error('安全验证计算未完成，请重试')
        }

        const encoded = window.btoa(JSON.stringify({
          algorithm: challenge.algorithm,
          challenge: challenge.challenge,
          number: solution.number,
          salt: challenge.salt,
          signature: challenge.signature,
        }))

        if (cancelled) return
        setStatus('verified')
        onPayloadRef.current(encoded)

        const expiresMs = parseExpiresMs(challenge.salt)
        if (expiresMs) {
          const remainingMs = Math.max(5_000, expiresMs - Date.now() - EXPIRY_SAFETY_MARGIN_MS)
          expiryTimeoutId = window.setTimeout(() => {
            if (cancelled) return
            onPayloadRef.current(null)
            setStatus('expired')
          }, remainingMs)
        }
      } catch (err) {
        if (cancelled) return
        const message = err instanceof Error && err.name === 'AbortError'
          ? '安全验证请求超时，请点击重试'
          : err instanceof Error && err.message
            ? err.message
            : '安全验证失败，请点击重试'
        setErrorDetail(message)
        setStatus('error')
        onPayloadRef.current(null)
      }
    }

    void run()

    return () => {
      cancelled = true
      clearTimers()
      fetchController.abort()
      solveController?.abort()
    }
  }, [resetNonce, attempt])

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex min-h-[52px] w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs transition-colors ${
        status === 'verified'
          ? 'border-success/40 bg-success/8 text-foreground'
          : status === 'error' || status === 'expired'
            ? 'border-warning/50 bg-warning/10 text-foreground'
            : 'border-default-200 bg-default-100/50 text-default-600'
      }`}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {status === 'verifying' && (
          <>
            <span
              className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-default-300 border-t-primary"
              aria-hidden="true"
            />
            <span className="truncate font-medium">正在进行人机安全验证…</span>
          </>
        )}

        {status === 'verified' && (
          <>
            <span
              className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-success text-white"
              aria-hidden="true"
            >
              <IconCheck className="h-3.5 w-3.5 stroke-[2.5]" />
            </span>
            <span className="truncate font-medium text-success">已通过人机安全验证</span>
          </>
        )}

        {(status === 'expired' || status === 'error') && (
          <>
            <IconAlertTriangle className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            <span className="text-warning-600 dark:text-warning-400">
              {status === 'expired' ? '安全验证已过期，请重新验证' : errorDetail || '安全验证失败'}
            </span>
          </>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {(status === 'expired' || status === 'error') && (
          <button
            type="button"
            onClick={handleRetry}
            className="inline-flex items-center gap-1 rounded-md bg-primary/12 px-2 py-1 text-xs font-semibold text-primary transition-colors hover:bg-primary/20"
          >
            <IconRefresh className="h-3 w-3" aria-hidden="true" />
            重试
          </button>
        )}
        <span
          className="inline-flex items-center gap-1 text-[10px] font-medium tracking-wide text-default-400 select-none"
          title="由自托管 ALTCHA 提供隐私友好的本地算力验证"
        >
          <IconShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          ALTCHA
        </span>
      </div>
    </div>
  )
}
