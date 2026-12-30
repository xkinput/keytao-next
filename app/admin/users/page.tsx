'use client'

import { IconDotsVertical } from '@tabler/icons-react'
import {
  Table,
  TableHeader,
  TableColumn,
  TableBody,
  TableRow,
  TableCell,
  Chip,
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Input,
  Spinner,
} from '@/lib/heroui-compat'
import { useAPI, apiRequest } from '@/lib/hooks/useSWR'
import { useRef, useState } from 'react'
import { useAuthStore } from '@/lib/store/auth'
import {
  matchesUser, PlanStatusCell, QuotaCell, selectClass, subscriptionTier, tierOptions,
  UserIdentityCell, userName, type BillingUser,
} from '../billing/shared'
import PlanUsageDetails from './PlanUsageDetails'

interface Role {
  id: number
  name: string
  value: string
}

interface User extends BillingUser {
  qqId: string | null
  telegramId: string | null
  status: string
  createAt: string
  roles: Role[]
  _count: { batches: number; pullRequests: number }
}

const regDateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeZone: 'Asia/Shanghai' })

export default function UsersPage() {
  const { data, error, isLoading, mutate } = useAPI<{ users: User[] }>('/api/admin/users', { keepPreviousData: false })
  const { isRootAdmin } = useAuthStore()
  const [togglingId, setTogglingId] = useState<number | null>(null)
  const [query, setQuery] = useState('')
  const [tier, setTier] = useState('')
  const [selected, setSelected] = useState<User | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const users = (data?.users ?? []).filter(user => matchesUser(user, query) &&
    (!tier || (tier === 'expired' ? subscriptionTier(user.subscription) : user.subscription.tier) === tier))

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'ENABLE': return 'success'
      case 'DISABLE': return 'warning'
      case 'BANNED': return 'danger'
      default: return 'default'
    }
  }

  const getStatusText = (status: string) => {
    switch (status) {
      case 'ENABLE': return '正常'
      case 'DISABLE': return '禁用'
      case 'BANNED': return '封禁'
      default: return status
    }
  }

  const openDetails = (user: User) => {
    setSelected(user)
    dialog.current?.showModal()
  }

  const handleToggleManager = async (user: User) => {
    setTogglingId(user.id)
    try {
      const hasManager = user.roles.some(r => r.value === 'R:MANAGER')
      await apiRequest(`/api/admin/users/${user.id}/role`, {
        method: 'PUT',
        body: { role: hasManager ? null : 'R:MANAGER' },
        withAuth: true,
      })
      await mutate()
    } catch (e) {
      console.error(e)
    } finally {
      setTogglingId(null)
    }
  }

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Spinner size="lg" label="加载中..." />
      </div>
    )
  }

  return (
    <div className="min-h-screen">
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="flex flex-wrap justify-between items-center gap-4 mb-6">
          <h1 className="text-3xl font-bold">用户管理</h1>
          <p className="text-sm text-default-500 tabular-nums">显示 {users.length} / {data?.users.length ?? 0} 个用户</p>
        </div>
        <div className="mb-4 flex flex-wrap items-center gap-2.5">
          <Input
            aria-label="搜索用户"
            className="w-full max-w-xs"
            placeholder="搜索 ID、用户名、昵称或邮箱"
            value={query}
            onValueChange={setQuery}
          />
          <select aria-label="筛选订阅等级" className={selectClass} value={tier} onChange={event => setTier(event.target.value)}>
            <option value="">全部订阅等级</option>
            {Object.entries(tierOptions).map(([key, [label]]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </div>
        {error && <p role="alert" className="mb-4 text-danger">{error.message}</p>}

        <Table aria-label="用户列表">
          <TableHeader>
            <TableColumn>用户</TableColumn>
            <TableColumn>联系方式</TableColumn>
            <TableColumn>状态 · 角色</TableColumn>
            <TableColumn>套餐</TableColumn>
            <TableColumn>今天还剩</TableColumn>
            <TableColumn>本月还剩</TableColumn>
            <TableColumn>额度包还剩</TableColumn>
            <TableColumn className="text-right">批次 / 词条</TableColumn>
            <TableColumn>注册时间</TableColumn>
            <TableColumn pin="right">操作</TableColumn>
          </TableHeader>
          <TableBody emptyContent="没有符合条件的用户">
            {users.map((user) => {
              const isRoot = user.roles.some(r => r.value === 'R:ROOT')
              const isManager = user.roles.some(r => r.value === 'R:MANAGER')
              const canToggleManager = isRootAdmin && !isRoot
              const bindings = [
                user.qqId ? `QQ ${user.qqId}` : null,
                user.telegramId ? `TG ${user.telegramId}` : null,
              ].filter(Boolean).join(' · ')
              return (
                <TableRow key={user.id} data-selected={selected?.id === user.id ? 'true' : undefined}>
                  <TableCell><UserIdentityCell user={user} /></TableCell>
                  <TableCell>
                    <div className="min-w-[120px] max-w-[200px]">
                      {user.email ? (
                        <div className="truncate text-sm text-foreground" title={user.email}>{user.email}</div>
                      ) : !bindings ? (
                        <span className="text-default-400">—</span>
                      ) : null}
                      {bindings && (
                        <div className="mt-0.5 truncate text-xs text-default-500 tabular-nums" title={bindings}>
                          {bindings}
                        </div>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <div className="flex flex-col items-start gap-1">
                      <div className="flex items-center gap-1.5">
                        <Chip color={getStatusColor(user.status)} variant="flat" size="sm">
                          {getStatusText(user.status)}
                        </Chip>
                        {isRoot ? (
                          <Chip color="danger" variant="flat" size="sm">初始管理员</Chip>
                        ) : isManager ? (
                          <Chip color="primary" variant="flat" size="sm">管理员</Chip>
                        ) : null}
                      </div>
                      {!isRoot && !isManager && (
                        <span className="text-[11.5px] text-default-500">普通用户</span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell><PlanStatusCell subscription={user.subscription} /></TableCell>
                  <TableCell><QuotaCell pair={user.aiQuota.today} /></TableCell>
                  <TableCell><QuotaCell pair={user.aiQuota.period} /></TableCell>
                  <TableCell><QuotaCell pair={user.aiQuota.pack} /></TableCell>
                  <TableCell className="whitespace-nowrap text-right tabular-nums">
                    <div className="font-medium text-foreground">{user._count.batches.toLocaleString('zh-CN')} / {user._count.pullRequests.toLocaleString('zh-CN')}</div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-xs text-default-600 tabular-nums">
                    {regDateFormat.format(new Date(user.createAt))}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {canToggleManager ? (
                      <div className="inline-flex items-center justify-end gap-1">
                        <div className="hidden items-center gap-1 sm:inline-flex">
                          <Button size="sm" variant="flat" color="primary" onPress={() => openDetails(user)}>
                            分配
                          </Button>
                          <Dropdown>
                            <DropdownTrigger>
                              <Button
                                isIconOnly
                                size="sm"
                                variant="light"
                                isLoading={togglingId === user.id}
                                aria-label="更多操作"
                              >
                                <IconDotsVertical aria-hidden="true" className="h-4 w-4" />
                              </Button>
                            </DropdownTrigger>
                            <DropdownMenu>
                              <DropdownItem
                                key="role"
                                className={isManager ? 'text-danger' : undefined}
                                onPress={() => void handleToggleManager(user)}
                              >
                                {isManager ? '移除管理员' : '设为管理员'}
                              </DropdownItem>
                            </DropdownMenu>
                          </Dropdown>
                        </div>
                        <div className="sm:hidden">
                          <Dropdown>
                            <DropdownTrigger>
                              <Button
                                isIconOnly
                                size="sm"
                                variant="flat"
                                isLoading={togglingId === user.id}
                                aria-label="用户操作"
                              >
                                <IconDotsVertical aria-hidden="true" className="h-4 w-4" />
                              </Button>
                            </DropdownTrigger>
                            <DropdownMenu>
                              <DropdownItem key="plan" onPress={() => openDetails(user)}>计划与用量</DropdownItem>
                              <DropdownItem
                                key="role"
                                className={isManager ? 'text-danger' : undefined}
                                onPress={() => void handleToggleManager(user)}
                              >
                                {isManager ? '移除管理员' : '设为管理员'}
                              </DropdownItem>
                            </DropdownMenu>
                          </Dropdown>
                        </div>
                      </div>
                    ) : (
                      <Button size="sm" variant="flat" color="primary" onPress={() => openDetails(user)}>
                        分配
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>

        <dialog
          ref={dialog}
          aria-labelledby="plan-usage-title"
          onClose={() => setSelected(null)}
          className="m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-5xl overscroll-contain overflow-y-auto rounded-xl bg-background p-5 text-foreground shadow-xl backdrop:overflow-hidden backdrop:overscroll-contain backdrop:bg-black/50"
        >
          <div className="mb-4 flex items-center justify-between gap-3">
            <h1 id="plan-usage-title" className="text-xl font-semibold">计划与用量{selected && ` · ${userName(selected)} (#${selected.id})`}</h1>
            <form method="dialog"><button className="rounded-md border border-default-300 px-3 py-1.5 text-sm" autoFocus>关闭</button></form>
          </div>
          {selected && <PlanUsageDetails key={selected.id} userId={selected.id} onChange={() => mutate()} />}
        </dialog>
      </main>
    </div>
  )
}
