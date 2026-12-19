'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Card, CardHeader, CardBody, CardFooter, Input, Button, Divider } from '@/lib/heroui-compat'
import { useAuthStore } from '@/lib/store/auth'
import { formatAuthErrorMessage } from '@/lib/authErrorMessage'
import { apiRequest } from '@/lib/hooks/useSWR'
import { TurnstileWidget } from '@/app/components/TurnstileWidget'

const TURNSTILE_SITE_KEY = (process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '').trim()

interface AdminCheckResponse {
  totalPhrases: number
  totalIssues: number
  totalUsers: number
  totalPullRequests: number
  pendingSyncBatches: number
  isRootAdmin: boolean
}

export default function LoginPage() {
  const router = useRouter()
  const setAuth = useAuthStore((state) => state.setAuth)
  const setAdminStatus = useAuthStore((state) => state.setAdminStatus)
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null)
  const [turnstileReset, setTurnstileReset] = useState(0)
  const [redirectPath, setRedirectPath] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const raw = params.get('redirect') ?? ''
    if (raw.startsWith('/') && !raw.startsWith('//')) {
      setRedirectPath(raw)
    }
  }, [])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setError('请先完成人机安全验证')
      return
    }
    setLoading(true)

    try {
      const data = await apiRequest<{ token: string; user: { id: number; name: string } }>(
        '/api/auth/login',
        {
          method: 'POST',
          body: {
            name,
            password,
            ...(turnstileToken ? { turnstileToken } : {}),
          },
          withAuth: false
        }
      )

      setAuth(data.token, data.user)

      // Check admin status immediately after login
      try {
        const adminData = await apiRequest<AdminCheckResponse>(
          '/api/admin/stats',
          { withAuth: true }
        )
        setAdminStatus(true, adminData.isRootAdmin)
      } catch {
        // Not an admin, set checked flag to avoid future checks
        setAdminStatus(false, false)
      }

      const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null
      const redirect = params?.get('redirect') ?? ''
      const target = redirect.startsWith('/') && !redirect.startsWith('//') ? redirect : '/'
      router.push(target)
      router.refresh()
    } catch (err: unknown) {
      setError(formatAuthErrorMessage(err, '登录失败'))
      if (TURNSTILE_SITE_KEY) setTurnstileReset(n => n + 1)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="flex flex-col gap-1 items-center pb-6 pt-8">
          <h1 className="text-3xl font-bold">KeyTao</h1>
          <p className="text-small text-default-500">登录到你的账号</p>
        </CardHeader>

        <CardBody className="gap-4 px-8">
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <Input
              label="用户名"
              placeholder="请输入用户名"
              value={name}
              onValueChange={setName}
              isRequired
              variant="bordered"
            />

            <Input
              label="密码"
              placeholder="请输入密码"
              type="password"
              value={password}
              onValueChange={setPassword}
              isRequired
              variant="bordered"
            />

            {TURNSTILE_SITE_KEY && (
              <TurnstileWidget
                siteKey={TURNSTILE_SITE_KEY}
                onToken={setTurnstileToken}
                resetNonce={turnstileReset}
              />
            )}

            {error && (
              <p className="text-danger text-small">{error}</p>
            )}

            <Button
              type="submit"
              color="primary"
              size="lg"
              isLoading={loading}
              isDisabled={Boolean(TURNSTILE_SITE_KEY && !turnstileToken)}
              className="w-full"
            >
              登录
            </Button>
          </form>
        </CardBody>

        <Divider />

        <CardFooter className="flex flex-col gap-2 px-8 py-6">
          <div className="flex items-center justify-center gap-1 text-small">
            <span>还没有账号？</span>
            <Link
              href={redirectPath ? `/register?redirect=${encodeURIComponent(redirectPath)}` : '/register'}
              className="text-primary hover:underline"
            >
              立即注册
            </Link>
          </div>
        </CardFooter>
      </Card>
    </div>
  )
}
