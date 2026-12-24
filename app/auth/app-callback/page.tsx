'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Button, Card, CardBody, CardHeader, Chip, Spinner } from '@/lib/heroui-compat'
import { useAuthStore } from '@/lib/store/auth'
import { useClientReady } from '@/lib/hooks/useClientReady'
import { apiRequest } from '@/lib/hooks/useSWR'

const CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/
const STATE_RE = /^[A-Za-z0-9_-]{16,128}$/

export default function AppAuthCallbackPage() {
  const router = useRouter()
  const isClientReady = useClientReady()
  const { user, token, clearAuth } = useAuthStore()
  const [paramsReady, setParamsReady] = useState(false)
  const [challenge, setChallenge] = useState('')
  const [stateParam, setStateParam] = useState('')
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [authorizing, setAuthorizing] = useState(false)
  const [callbackUrl, setCallbackUrl] = useState<string | null>(null)
  const [authJti, setAuthJti] = useState<string | null>(null)
  const [completed, setCompleted] = useState(false)
  const [closeBlockedHint, setCloseBlockedHint] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    setChallenge(params.get('challenge')?.trim() ?? '')
    setStateParam(params.get('state')?.trim() ?? '')
    setMode(params.get('mode') === 'register' ? 'register' : 'login')
    if (params.get('done') === '1') {
      setCompleted(true)
    }
    setParamsReady(true)
  }, [])

  const validParams = CHALLENGE_RE.test(challenge) && STATE_RE.test(stateParam)
  const loggedIn = isClientReady && Boolean(token && user)

  useEffect(() => {
    if (!paramsReady || !isClientReady || completed || !validParams || loggedIn) return
    const nextPath = `/auth/app-callback?challenge=${encodeURIComponent(challenge)}&state=${encodeURIComponent(stateParam)}`
    const target = mode === 'register'
      ? `/register?redirect=${encodeURIComponent(nextPath)}`
      : `/login?redirect=${encodeURIComponent(nextPath)}`
    router.replace(target)
  }, [paramsReady, isClientReady, completed, validParams, loggedIn, challenge, stateParam, mode, router])

  useEffect(() => {
    if (!authJti || completed) return
    let cancelled = false
    const deadline = Date.now() + 75_000

    const pollStatus = async () => {
      if (cancelled || Date.now() > deadline) return
      try {
        const res = await apiRequest<{ completed: boolean }>(
          `/api/auth/app-pkce/status?jti=${encodeURIComponent(authJti)}`
        )
        if (!cancelled && res.completed) {
          setCompleted(true)
          router.replace('/auth/app-callback?done=1')
        }
      } catch {
        // Ignore transient network hiccups while waiting for the App callback.
      }
    }

    const timer = window.setInterval(() => {
      if (Date.now() > deadline) {
        window.clearInterval(timer)
        return
      }
      void pollStatus()
    }, 1200)

    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void pollStatus()
      }
    }
    window.addEventListener('focus', onFocusOrVisible)
    document.addEventListener('visibilitychange', onFocusOrVisible)

    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocusOrVisible)
      document.removeEventListener('visibilitychange', onFocusOrVisible)
    }
  }, [authJti, completed, router])

  const handleAuthorize = useCallback(async () => {
    if (!validParams || authorizing) return
    setAuthorizing(true)
    setError('')
    setCompleted(false)
    setCloseBlockedHint(false)
    try {
      const res = await apiRequest<{ callbackUrl: string; jti?: string }>('/api/auth/app-pkce/authorize', {
        method: 'POST',
        body: { codeChallenge: challenge, state: stateParam },
      })
      setCallbackUrl(res.callbackUrl)
      setAuthJti(res.jti ?? null)
      window.location.href = res.callbackUrl
    } catch (err) {
      setError(err instanceof Error ? err.message : '授权失败，请重试')
    } finally {
      setAuthorizing(false)
    }
  }, [validParams, authorizing, challenge, stateParam])

  function handleSwitchAccount() {
    clearAuth()
    const nextPath = `/auth/app-callback?challenge=${encodeURIComponent(challenge)}&state=${encodeURIComponent(stateParam)}`
    router.replace(`/login?redirect=${encodeURIComponent(nextPath)}`)
  }

  function handleCloseTab() {
    window.close()
    window.setTimeout(() => {
      setCloseBlockedHint(true)
    }, 150)
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-background">
      <Card className="w-full max-w-md border border-default-200">
        <CardHeader className="flex flex-col items-center gap-1.5 pt-8 pb-4 text-center">
          <h1 className="text-2xl font-bold text-foreground">
            {completed ? 'KeyTao App 已登录成功' : '授权 KeyTao App 登录'}
          </h1>
          <p className="text-sm text-default-500">
            {completed
              ? '客户端已完成账号授权，你可以安全关闭该网页'
              : '通过一次性安全授权码回跳客户端，浏览器与 App 将共享同一账号'}
          </p>
        </CardHeader>
        <CardBody className="gap-4 px-8 pb-8">
          {!paramsReady || !isClientReady ? (
            <div className="flex justify-center py-6"><Spinner label="正在检查登录状态…" /></div>
          ) : completed ? (
            <div className="space-y-4 text-center">
              <div className="flex justify-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-success/15 text-success">
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-8 w-8"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="10" />
                    <path d="m9 12 2 2 4-4" />
                  </svg>
                </div>
              </div>
              {loggedIn && user && (
                <div className="flex justify-center">
                  <Chip color="success" variant="flat" size="md">
                    {user.nickname && user.nickname !== user.name
                      ? `${user.nickname} (@${user.name})`
                      : user.name}
                  </Chip>
                </div>
              )}
              <p className="text-sm text-default-600">
                KeyTao App 已完成登录同步，现在可以直接关闭此网页并返回客户端使用。
              </p>
              <Button color="primary" size="lg" onPress={handleCloseTab} className="w-full">
                关闭此网页
              </Button>
              {closeBlockedHint && (
                <p className="text-xs text-default-500">
                  浏览器限制了自动关闭标签页，请直接手动关闭当前窗口或标签页。
                </p>
              )}
              <div className="flex items-center justify-between gap-2 text-xs text-default-500 pt-1">
                <a href="keytao://ime/open" className="text-primary hover:underline">
                  返回 KeyTao App
                </a>
                <Link href="/ai?from=app" className="hover:underline">
                  前往 KeyTao AI 订阅中心
                </Link>
              </div>
            </div>
          ) : !validParams ? (
            <div className="space-y-3 text-center">
              <p className="text-sm text-danger">授权参数无效或已过期，请回到 KeyTao App 重新点击登录。</p>
              <Button as="a" href="keytao://ime/open" color="primary" className="w-full">
                返回 KeyTao App
              </Button>
            </div>
          ) : !loggedIn ? (
            <div className="flex justify-center py-6"><Spinner label="正在前往登录…" /></div>
          ) : callbackUrl ? (
            <div className="space-y-3 text-center">
              <p className="text-sm text-success font-medium">
                授权码已生成，正在唤起 KeyTao App…
              </p>
              <p className="text-xs text-default-500">
                如果浏览器弹窗询问是否打开「KeyTao」，请点击允许；客户端完成登录后此页将自动更新（授权码 60 秒内有效）。
              </p>
              <Button as="a" href={callbackUrl} color="primary" size="lg" className="w-full">
                立即打开 KeyTao App 完成登录
              </Button>
              <Button variant="flat" size="sm" onPress={handleAuthorize} isLoading={authorizing} className="w-full">
                重新生成授权码
              </Button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl border border-default-200 bg-default-50/70 p-4 text-center space-y-1.5">
                <p className="text-xs text-default-500">当前网页登录账号</p>
                <div className="flex justify-center">
                  <Chip color="primary" variant="flat" size="md">
                    {user?.nickname && user.nickname !== user.name
                      ? `${user.nickname} (@${user.name})`
                      : user?.name}
                  </Chip>
                </div>
              </div>

              {error && <p className="text-sm text-danger text-center">{error}</p>}

              <Button
                color="primary"
                size="lg"
                isLoading={authorizing}
                onPress={handleAuthorize}
                className="w-full"
              >
                授权并登录 KeyTao App
              </Button>
              <div className="flex items-center justify-between gap-2 text-xs text-default-500">
                <button
                  type="button"
                  onClick={handleSwitchAccount}
                  className="text-primary hover:underline"
                >
                  切换其他账号
                </button>
                <Link href="/ai?from=app" className="hover:underline">
                  前往 KeyTao AI 订阅中心
                </Link>
              </div>
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  )
}
