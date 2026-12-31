'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  Card,
  CardBody,
  CardHeader,
  Button,
  Chip,
  Input,
  Divider,
  Switch,
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
} from '@/lib/heroui-compat'
import { useAPI, apiRequest } from '@/lib/hooks/useSWR'
import { useAuthStore } from '@/lib/store/auth'
import {
  IconChartBarPopular,
  IconCloud,
  IconFileDescription,
  IconGitPullRequest,
  IconLock,
  IconCalendar,
  IconClockHour4,
  IconCircleCheck,
  IconSparkles,
} from '@tabler/icons-react'
import BatchStatusSummary, { type BatchSummaryFields } from '@/app/components/BatchStatusSummary'
import { ADMIN_BATCH_STATUS } from '@/lib/constants/adminBatchStatus'
import { PlatformBindingCard } from '@/app/components/PlatformBindingCard'
import { UserBadges } from '@/app/components/UserBadges'
import { AiQuotaSummary, type AiQuotaUsage } from '@/app/components/AiQuotaSummary'
import { batchTitle } from '@/lib/batchDescription'

interface BatchStatus {
  Draft?: number
  Submitted?: number
  Approved?: number
  Rejected?: number
  Published?: number
}

interface PRStatus {
  Pending?: number
  Approved?: number
  Rejected?: number
}

interface RecentBatch extends BatchSummaryFields {
  id: string
  description: string | null
  status: string
  createAt: string
  _count: {
    pullRequests: number
  }
}

interface UserStats {
  batchesCount: number
  pullRequestsCount: number
  batchesByStatus: BatchStatus
  pullRequestsByStatus: PRStatus
  recentBatches: RecentBatch[]
}

interface ProfileAiEntitlement {
  tier: string
  planName: string | null
  status: string
  expiresAt: string | null
  daysRemaining: number
  canClaimTrial: boolean
  hasUsedTrial?: boolean
  trialDays: number
  usage: AiQuotaUsage
}

interface InputMemorySummary {
  revision: number
  count: number
  bytes: number
  updatedAt: string | null
  clearedAt: number | null
}

interface CloudUsageSummary {
  tier: string
  themes: { used: number; limit: number }
  keyboards: { used: number; limit: number }
  schemes: { used: number; limit: number }
}

export default function ProfilePage() {
  const router = useRouter()
  const user = useAuthStore(state => state.user)
  const setAuth = useAuthStore(state => state.setAuth)
  const clearAuth = useAuthStore(state => state.clearAuth)

  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [isChangingPassword, setIsChangingPassword] = useState(false)
  const [passwordError, setPasswordError] = useState('')
  const [passwordSuccess, setPasswordSuccess] = useState(false)
  const [isLoggingOut, setIsLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState('')

  const [isEditingProfile, setIsEditingProfile] = useState(false)
  const [editNickname, setEditNickname] = useState('')
  const [editEmail, setEditEmail] = useState('')
  const [isSavingProfile, setIsSavingProfile] = useState(false)
  const [profileError, setProfileError] = useState('')
  const [profileSuccess, setProfileSuccess] = useState(false)

  const [isClearMemoryOpen, setIsClearMemoryOpen] = useState(false)
  const [isClearingMemory, setIsClearingMemory] = useState(false)
  const [clearMemoryError, setClearMemoryError] = useState('')

  const { data: stats, isLoading } = useAPI<UserStats>('/api/user/stats')
  const { data: entitlement } = useAPI<ProfileAiEntitlement>(user ? '/api/ai/entitlement' : null)
  const { data: inputMemory, mutate: mutateInputMemory } = useAPI<InputMemorySummary>(
    user ? '/api/user/input-memory' : null,
  )
  const { data: cloudUsage } = useAPI<CloudUsageSummary>(
    user ? '/api/user/cloud-usage' : null,
  )

  const handleEditProfile = () => {
    setEditNickname(user?.nickname || '')
    setEditEmail(user?.email || '')
    setIsEditingProfile(true)
    setProfileError('')
    setProfileSuccess(false)
  }

  const handleCancelEdit = () => {
    setIsEditingProfile(false)
    setEditNickname('')
    setEditEmail('')
    setProfileError('')
    setProfileSuccess(false)
  }

  const handleSaveProfile = async () => {
    setProfileError('')
    setProfileSuccess(false)
    setIsSavingProfile(true)

    try {
      const data = await apiRequest<{
        message: string
        user: { id: number; name: string; nickname?: string | null; email?: string | null }
      }>('/api/user/update-profile', {
        withAuth: true,
        method: 'POST',
        body: {
          nickname: editNickname,
          email: editEmail
        }
      })

      const currentAuth = useAuthStore.getState()
      if (currentAuth.token && currentAuth.user?.id === data.user.id) {
        setAuth(currentAuth.token, { ...currentAuth.user, ...data.user })
      }

      setProfileSuccess(true)
      setIsEditingProfile(false)
    } catch (error) {
      console.error('Update profile error:', error)
      setProfileError(error instanceof Error ? error.message : '更新失败，请稍后重试')
    } finally {
      setIsSavingProfile(false)
    }
  }

  // Auto-hide success messages after 3 seconds
  useEffect(() => {
    if (profileSuccess) {
      const timer = setTimeout(() => {
        setProfileSuccess(false)
      }, 3000)
      return () => clearTimeout(timer)
    }
  }, [profileSuccess])

  const handleChangePassword = async () => {
    if (isChangingPassword || isLoggingOut || !user) return

    setPasswordError('')
    setPasswordSuccess(false)

    if (!currentPassword || !newPassword || !confirmPassword) {
      setPasswordError('请填写所有密码字段')
      return
    }

    if (newPassword !== confirmPassword) {
      setPasswordError('新密码与确认密码不一致')
      return
    }

    if (newPassword.length < 8) {
      setPasswordError('新密码长度至少为8个字符')
      return
    }

    setIsChangingPassword(true)

    try {
      const data = await apiRequest<{ message: string; token: string }>('/api/user/change-password', {
        withAuth: true,
        method: 'POST',
        body: {
          currentPassword,
          newPassword
        }
      })

      setAuth(data.token, user)
      setPasswordSuccess(true)
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
    } catch (error) {
      console.error('Change password error:', error)
      setPasswordError(error instanceof Error ? error.message : '修改密码失败，请稍后重试')
    } finally {
      setIsChangingPassword(false)
    }
  }

  const handleLogoutAll = async () => {
    if (isChangingPassword || isLoggingOut) return

    setLogoutError('')
    setIsLoggingOut(true)
    try {
      await apiRequest('/api/auth/logout-all', { method: 'POST', withAuth: true })
      clearAuth()
      router.replace('/login')
    } catch (error) {
      setLogoutError(error instanceof Error ? error.message : '退出失败，请稍后重试')
    } finally {
      setIsLoggingOut(false)
    }
  }

  const handleClearInputMemory = async () => {
    if (isClearingMemory) return
    setClearMemoryError('')
    setIsClearingMemory(true)
    try {
      const updated = await apiRequest<InputMemorySummary>('/api/user/input-memory', {
        method: 'DELETE',
        withAuth: true,
      })
      await mutateInputMemory(updated, { revalidate: false })
      setIsClearMemoryOpen(false)
    } catch (error) {
      setClearMemoryError(error instanceof Error ? error.message : '清空失败，请稍后重试')
    } finally {
      setIsClearingMemory(false)
    }
  }

  if (!user) {
    return (
      <div className="min-h-[calc(100vh-4rem)] flex items-center justify-center">
        <Card>
          <CardBody>
            <p className="text-center text-default-500">请先登录</p>
            <Button
              color="primary"
              className="mt-4"
              onPress={() => router.push('/login')}
            >
              前往登录
            </Button>
          </CardBody>
        </Card>
      </div>
    )
  }

  return (
    <main className="min-h-dvh py-8 md:py-10">
      <div className="app-container max-w-5xl">
        <header className="mb-6 flex flex-col gap-3 border-b border-default-200/70 pb-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="page-kicker">账户中心</p>
            <h1 className="page-title">我的资料</h1>
            <p className="mt-2 text-sm text-default-500">查看统计信息、AI 用量额度与账户绑定设置</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-default-200/80 bg-content1 px-3.5 py-2">
            <span className="min-w-0 break-words text-sm font-semibold text-foreground">{user.nickname || user.name}</span>
            <UserBadges />
          </div>
        </header>

        <div className="grid gap-6">
          {/* User Info Card */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between w-full">
                <h2 className="text-xl font-semibold">账户信息</h2>
                {!isEditingProfile && (
                  <Button
                    size="sm"
                    color="primary"
                    variant="flat"
                    onPress={handleEditProfile}
                  >
                    编辑资料
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardBody>
              {isEditingProfile ? (
                <div className="space-y-4">
                  <Input
                    label="昵称"
                    placeholder="请输入昵称"
                    value={editNickname}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setEditNickname(e.target.value)}
                    isDisabled={isSavingProfile}
                  />
                  <Input
                    type="email"
                    label="邮箱"
                    placeholder="请输入邮箱"
                    value={editEmail}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setEditEmail(e.target.value)}
                    isDisabled={isSavingProfile}
                  />

                  {profileError && (
                    <p className="text-sm text-danger">{profileError}</p>
                  )}

                  <div className="flex gap-2">
                    <Button
                      color="primary"
                      onPress={handleSaveProfile}
                      isLoading={isSavingProfile}
                      isDisabled={isSavingProfile}
                    >
                      保存
                    </Button>
                    <Button
                      variant="flat"
                      onPress={handleCancelEdit}
                      isDisabled={isSavingProfile}
                    >
                      取消
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="grid sm:grid-cols-2 gap-4">
                    <div>
                      <p className="text-sm text-default-600">用户名</p>
                      <p className="text-lg font-semibold">{user.name}</p>
                    </div>
                    <div>
                      <p className="text-sm text-default-600">昵称</p>
                      <p className="text-lg font-semibold">{user.nickname || "未设置"}</p>
                    </div>
                    <div>
                      <p className="text-sm text-default-600">邮箱</p>
                      <p className="text-lg font-semibold">{user.email || "未设置"}</p>
                    </div>
                  </div>

                  {profileSuccess && (
                    <p className="text-sm text-success mt-4">资料更新成功！</p>
                  )}
                </>
              )}
            </CardBody>
          </Card>

          {/* AI Quota Summary Card */}
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                <div className="flex items-center gap-2">
                  <IconSparkles aria-hidden="true" className="w-5 h-5 text-primary" />
                  <h2 className="text-xl font-semibold">KeyTao AI 服务与额度</h2>
                </div>
                <Button as={Link} href="/ai" size="sm" color="primary" variant="flat">
                  前往管理与订阅
                </Button>
              </div>
            </CardHeader>
            <CardBody>
              {!entitlement ? (
                <p className="text-sm text-default-500">正在加载 AI 额度…</p>
              ) : (() => {
                const hasActive = entitlement.status === 'ACTIVE' || entitlement.status === 'TRIAL'
                const bonusPredict = entitlement.usage.bonus.predict
                const bonusTransform = entitlement.usage.bonus.transform
                const bonusPredictUsed = entitlement.usage.bonus.predictUsed ?? 0
                const bonusTransformUsed = entitlement.usage.bonus.transformUsed ?? 0
                const bonusPredictTotal = entitlement.usage.bonus.predictTotal ?? (bonusPredict + bonusPredictUsed)
                const bonusTransformTotal = entitlement.usage.bonus.transformTotal ?? (bonusTransform + bonusTransformUsed)
                const hasBonus = bonusPredictTotal > 0 || bonusTransformTotal > 0
                const planLabel = entitlement.status === 'TRIAL'
                  ? `试用中 · 剩 ${entitlement.daysRemaining} 天`
                  : entitlement.status === 'ACTIVE'
                    ? `${entitlement.planName ?? 'AI 会员'} · 已订阅`
                    : (bonusPredict > 0 || bonusTransform > 0)
                      ? '单次额度包'
                      : entitlement.status === 'EXPIRED'
                        ? '订阅已到期'
                        : '未订阅'
                return (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <Chip size="sm" color={hasActive || bonusPredict > 0 || bonusTransform > 0 ? 'primary' : 'default'} variant="flat">
                        {planLabel}
                      </Chip>
                      {hasActive && entitlement.expiresAt && (
                        <span className="text-xs text-default-500">
                          到期：{new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(entitlement.expiresAt))}
                        </span>
                      )}
                    </div>

                    {hasActive || hasBonus ? (
                      <AiQuotaSummary status={entitlement.status} usage={entitlement.usage} />
                    ) : (
                      <p className="text-sm text-default-500">
                        {entitlement.canClaimTrial
                          ? `当前未订阅，可前往订阅页免费开启 ${entitlement.trialDays} 天试用。`
                          : entitlement.hasUsedTrial
                            ? `当前账号尚未开通 AI 服务（已试用过 ${entitlement.trialDays} 天）。`
                            : '当前账号尚未开通 AI 服务。'}
                      </p>
                    )}
                  </div>
                )
              })()}
            </CardBody>
          </Card>

          {/* Cloud Sync Card */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <IconCloud aria-hidden="true" className="w-5 h-5 text-primary" />
                <h2 className="text-xl font-semibold">云端同步</h2>
              </div>
            </CardHeader>
            <CardBody>
              <div className="divide-y divide-default-200/70">
                <div className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-foreground">输入记忆词条</span>
                    <Link href="/privacy" className="text-xs text-primary hover:underline underline-offset-4">
                      隐私说明
                    </Link>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-sm font-semibold tabular-nums text-foreground">
                      {inputMemory ? `${inputMemory.count.toLocaleString('zh-CN')} 条` : '—'}
                    </span>
                    <Button
                      size="sm"
                      color="danger"
                      variant="flat"
                      isDisabled={!inputMemory || (inputMemory.count === 0 && inputMemory.bytes === 0) || isClearingMemory}
                      onPress={() => {
                        setClearMemoryError('')
                        setIsClearMemoryOpen(true)
                      }}
                    >
                      清空
                    </Button>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 py-3">
                  <span className="text-sm font-medium text-foreground">主题</span>
                  <span className="font-mono text-sm font-semibold tabular-nums text-foreground">
                    {cloudUsage ? `${cloudUsage.themes.used} / ${cloudUsage.themes.limit}` : '—'}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 py-3">
                  <span className="text-sm font-medium text-foreground">键盘</span>
                  <span className="font-mono text-sm font-semibold tabular-nums text-foreground">
                    {cloudUsage ? `${cloudUsage.keyboards.used} / ${cloudUsage.keyboards.limit}` : '—'}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 py-3 last:pb-0">
                  <span className="text-sm font-medium text-foreground">方案</span>
                  <span className="font-mono text-sm font-semibold tabular-nums text-foreground">
                    {cloudUsage ? `${cloudUsage.schemes.used} / ${cloudUsage.schemes.limit}` : '—'}
                  </span>
                </div>
              </div>
              {clearMemoryError && !isClearMemoryOpen && (
                <p role="alert" className="mt-3 text-sm text-danger">{clearMemoryError}</p>
              )}
            </CardBody>
          </Card>

          {/* Statistics Card */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <IconChartBarPopular aria-hidden="true" className="w-5 h-5" />
                <h2 className="text-xl font-semibold">数据统计</h2>
              </div>
            </CardHeader>
            <CardBody>
              {isLoading ? (
                <p className="text-center text-default-500">加载中...</p>
              ) : stats ? (
                <div className="space-y-6">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                    <div className="text-center p-4 bg-primary-50 rounded-lg">
                      <IconFileDescription aria-hidden="true" className="w-8 h-8 mx-auto mb-2 text-primary" />
                      <p className="text-2xl font-bold text-primary">{stats.batchesCount}</p>
                      <p className="text-sm text-default-600">提交批次</p>
                    </div>
                    <div className="text-center p-4 bg-success-50 rounded-lg">
                      <IconGitPullRequest aria-hidden="true" className="w-8 h-8 mx-auto mb-2 text-success" />
                      <p className="text-2xl font-bold text-success">{stats.pullRequestsCount}</p>
                      <p className="text-sm text-default-600">修改提议</p>
                    </div>
                    <div className="text-center p-4 bg-warning-50 rounded-lg">
                      <IconClockHour4 aria-hidden="true" className="w-8 h-8 mx-auto mb-2 text-warning" />
                      <p className="text-2xl font-bold text-warning">
                        {stats.batchesByStatus.Submitted || 0}
                      </p>
                      <p className="text-sm text-default-600">{ADMIN_BATCH_STATUS.Submitted.label}批次</p>
                    </div>
                    <div className="text-center p-4 bg-secondary-50 rounded-lg">
                      <IconCircleCheck aria-hidden="true" className="w-8 h-8 mx-auto mb-2 text-secondary" />
                      <p className="text-2xl font-bold text-secondary">
                        {stats.batchesByStatus.Published || 0}
                      </p>
                      <p className="text-sm text-default-600">{ADMIN_BATCH_STATUS.Published.label}批次</p>
                    </div>
                  </div>

                  <Divider />

                  {/* Recent Batches */}
                  <div>
                    <h3 className="text-lg font-semibold mb-3 flex items-center gap-2">
                      <IconCalendar aria-hidden="true" className="w-5 h-5" />
                      最近的批次
                    </h3>
                    {stats.recentBatches.length > 0 ? (
                      <div className="space-y-2">
                        {stats.recentBatches.map((batch) => (
                          <Card
                            key={batch.id}
                            isPressable
                            onPress={() => router.push(`/batch/${batch.id}?status=all&onlyMine=true`)}
                            className="hover:bg-default-100"
                          >
                            <CardBody className="py-3">
                              <div className="flex items-center justify-between">
                                <div className="flex-1">
                                  <p className="font-medium">
                                    {batchTitle(batch.description) || '无描述'}
                                  </p>
                                  <p className="text-xs text-default-500 mt-1">
                                    {new Date(batch.createAt).toLocaleString('zh-CN')} · {batch._count.pullRequests} 个修改
                                  </p>
                                </div>
                                <BatchStatusSummary batch={batch} />
                              </div>
                            </CardBody>
                          </Card>
                        ))}
                      </div>
                    ) : (
                      <p className="text-center text-default-500 py-4">暂无批次记录</p>
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-center text-default-500">加载失败</p>
              )}
            </CardBody>
          </Card>

          {/* Platform Binding Card */}
          <PlatformBindingCard />

          <GithubContributionSettings key={user.id} />

          {/* Change Password Card */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <IconLock aria-hidden="true" className="w-5 h-5" />
                <h2 className="text-xl font-semibold">修改密码</h2>
              </div>
            </CardHeader>
            <CardBody>
              <div className="space-y-4 max-w-md">
                <Input
                  type="password"
                  label="当前密码"
                  placeholder="请输入当前密码"
                  value={currentPassword}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setCurrentPassword(e.target.value)}
                  isDisabled={isChangingPassword || isLoggingOut}
                />
                <Input
                  type="password"
                  label="新密码"
                  placeholder="请输入新密码（至少8个字符）"
                  value={newPassword}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewPassword(e.target.value)}
                  isDisabled={isChangingPassword || isLoggingOut}
                />
                <Input
                  type="password"
                  label="确认新密码"
                  placeholder="请再次输入新密码"
                  value={confirmPassword}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setConfirmPassword(e.target.value)}
                  isDisabled={isChangingPassword || isLoggingOut}
                />

                {passwordError && (
                  <p role="alert" className="text-sm text-danger">{passwordError}</p>
                )}

                {passwordSuccess && (
                  <p role="status" className="text-sm text-success">密码修改成功！</p>
                )}

                <Button
                  color="primary"
                  onPress={handleChangePassword}
                  isLoading={isChangingPassword}
                  isDisabled={isChangingPassword || isLoggingOut}
                >
                  修改密码
                </Button>

                <Divider />

                <div className="space-y-2" aria-live="polite">
                  <Button
                    type="button"
                    color="danger"
                    variant="flat"
                    onPress={handleLogoutAll}
                    isLoading={isLoggingOut}
                    isDisabled={isChangingPassword || isLoggingOut}
                  >
                    {isLoggingOut ? '退出中…' : '退出所有设备'}
                  </Button>
                  {logoutError && (
                    <p role="alert" className="text-sm text-danger">{logoutError}</p>
                  )}
                </div>
              </div>
            </CardBody>
          </Card>
        </div>
      </div>

      <Modal
        isOpen={isClearMemoryOpen}
        onOpenChange={(open: boolean) => {
          if (!isClearingMemory) setIsClearMemoryOpen(open)
        }}
        size="sm"
      >
        <ModalContent aria-labelledby="clear-input-memory-title">
          <ModalHeader id="clear-input-memory-title">清空输入记忆词条</ModalHeader>
          <ModalBody>
            <p className="text-sm text-default-600">
              清空后将删除云端保存的输入记忆词条，已登录设备下次同步时也会同步清空，无法恢复。
            </p>
            {clearMemoryError && (
              <p role="alert" className="text-sm text-danger">{clearMemoryError}</p>
            )}
          </ModalBody>
          <ModalFooter>
            <Button
              variant="flat"
              isDisabled={isClearingMemory}
              onPress={() => setIsClearMemoryOpen(false)}
            >
              取消
            </Button>
            <Button
              color="danger"
              isLoading={isClearingMemory}
              onPress={handleClearInputMemory}
            >
              确认清空
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </main>
  )
}

function GithubContributionSettings() {
  const { data, error: loadError, isLoading, mutate } = useAPI<{ recordGithubContribution?: boolean }>('/api/auth/me', {
    keepPreviousData: false,
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
  })
  const [isSaving, setIsSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const error = saveError || (loadError && !data ? '读取 GitHub 贡献设置失败' : '')

  const handleSave = async (recordGithubContribution: boolean) => {
    setIsSaving(true)
    setSaveError('')
    try {
      const { user } = await apiRequest<{ user: { id: number; recordGithubContribution: boolean } }>('/api/user/update-profile', {
        method: 'POST',
        body: { recordGithubContribution },
      })
      if (useAuthStore.getState().user?.id === user.id) {
        await mutate(current => ({ ...current, recordGithubContribution: user.recordGithubContribution }), { revalidate: false })
      }
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '更新失败，请稍后重试')
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <Card>
      <CardBody className="gap-2">
        <Switch
          isSelected={data?.recordGithubContribution ?? true}
          isDisabled={isLoading || isSaving}
          onValueChange={handleSave}
          aria-describedby="github-contribution-description"
        >
          记录我的 GitHub 贡献
        </Switch>
        <p id="github-contribution-description" className="text-sm text-default-600">
          关闭后，提交署名不再使用你的邮箱
        </p>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      </CardBody>
    </Card>
  )
}
