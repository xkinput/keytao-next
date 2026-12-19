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

export default function RegisterPage() {
  const router = useRouter()
  const setAuth = useAuthStore((state) => state.setAuth)
  const setAdminStatus = useAuthStore((state) => state.setAdminStatus)
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [nickname, setNickname] = useState('')
  const [email, setEmail] = useState('')
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null)
  const [turnstileReset, setTurnstileReset] = useState(0)
  const [fromApp, setFromApp] = useState(false)
  const [redirectPath, setRedirectPath] = useState('')
  const [registeredUser, setRegisteredUser] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('from') === 'app') setFromApp(true)
    const rawRedirect = params.get('redirect') ?? ''
    if (rawRedirect.startsWith('/') && !rawRedirect.startsWith('//')) {
      setRedirectPath(rawRedirect)
    }
  }, [])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')

    const trimmedEmail = email.trim()

    if (!trimmedEmail) {
      setError('邮箱不能为空')
      return
    }

    // Validate password match
    if (password !== confirmPassword) {
      setError('两次输入的密码不一致')
      return
    }

    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setError('请先完成人机安全验证')
      return
    }

    setLoading(true)

    try {
      const data = await apiRequest<{ token: string; user: { id: number; name: string } }>(
        '/api/auth/register',
        {
          method: 'POST',
          body: {
            name,
            password,
            nickname,
            email: trimmedEmail,
            ...(turnstileToken ? { turnstileToken } : {}),
          },
          withAuth: false
        }
      )

      // Save token and user info to zustand store
      if (data.token && data.user) {
        setAuth(data.token, data.user)

        // Check admin status immediately after registration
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
      }

      if (redirectPath) {
        router.push(redirectPath)
        router.refresh()
        return
      }

      if (fromApp) {
        setRegisteredUser(data.user.name)
        return
      }

      router.push('/')
      router.refresh()
    } catch (err: unknown) {
      setError(formatAuthErrorMessage(err, '注册失败'))
      if (TURNSTILE_SITE_KEY) setTurnstileReset(n => n + 1)
    } finally {
      setLoading(false)
    }
  }

  if (registeredUser) {
    const appLoginUrl = `keytao://ime/login?username=${encodeURIComponent(registeredUser)}`
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="flex flex-col gap-1 items-center pb-4 pt-8 text-center">
            <h1 className="text-2xl font-bold text-foreground">注册成功</h1>
            <p className="text-small text-default-500">
              账号 <span className="font-semibold text-foreground">{registeredUser}</span> 已创建完成
            </p>
          </CardHeader>
          <CardBody className="gap-3 px-8 pb-8">
            <p className="text-sm text-default-600 text-center">
              点击下方按钮即可直接切回 KeyTao App（已自动填入您的用户名），登录后可免费领取 AI 试用并开启云端同步。
            </p>
            <Button
              as="a"
              href={appLoginUrl}
              color="primary"
              size="lg"
              className="w-full"
            >
              返回 KeyTao App 登录
            </Button>
            <Button
              as={Link}
              href="/billing?from=app"
              variant="bordered"
              size="md"
              className="w-full"
            >
              继续前往网页 AI 订阅中心
            </Button>
          </CardBody>
        </Card>
      </div>
    )
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="flex flex-col gap-1 items-center pb-6 pt-8">
          <h1 className="text-3xl font-bold">KeyTao</h1>
          <p className="text-small text-default-500">
            {fromApp ? '创建 KeyTao 账号，完成后可一键返回 App' : '创建新账号'}
          </p>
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

            <Input
              label="确认密码"
              placeholder="请再次输入密码"
              type="password"
              value={confirmPassword}
              onValueChange={setConfirmPassword}
              isRequired
              variant="bordered"
              isInvalid={confirmPassword !== '' && password !== confirmPassword}
              errorMessage={confirmPassword !== '' && password !== confirmPassword ? '两次输入的密码不一致' : ''}
            />

            <Input
              label="昵称"
              placeholder="请输入昵称（可选）"
              value={nickname}
              onValueChange={setNickname}
              variant="bordered"
            />

            <Input
              label="邮箱"
              placeholder="请输入邮箱"
              type="email"
              value={email}
              onValueChange={setEmail}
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
              注册
            </Button>
          </form>
        </CardBody>

        <Divider />

        <CardFooter className="flex justify-center px-8 py-6">
          <div className="flex items-center gap-1 text-small">
            <span>已有账号？</span>
            <Link
              href={redirectPath ? `/login?redirect=${encodeURIComponent(redirectPath)}` : '/login'}
              className="text-primary hover:underline"
            >
              立即登录
            </Link>
          </div>
        </CardFooter>
      </Card>
    </div>
  )
}
