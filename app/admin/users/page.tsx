'use client'

import {
  Table,
  TableHeader,
  TableColumn,
  TableBody,
  TableRow,
  TableCell,
  Chip,
  Button,
  Input,
  Spinner,
} from '@/lib/heroui-compat'
import { useAPI, apiRequest } from '@/lib/hooks/useSWR'
import { useRef, useState } from 'react'
import { useAuthStore } from '@/lib/store/auth'
import { dateText, matchesUser, PlanChip, selectClass, subscriptionTier, tierOptions, userName, type BillingUser } from '../billing/shared'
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

export default function UsersPage() {
  const { data, error, isLoading, mutate } = useAPI<{ users: User[] }>('/api/admin/users', { keepPreviousData: false })
  const { isRootAdmin } = useAuthStore()
  const [togglingId, setTogglingId] = useState<number | null>(null)
  const [query, setQuery] = useState('')
  const [tier, setTier] = useState('')
  const [selected, setSelected] = useState<User | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const users = (data?.users ?? []).filter(user => matchesUser(user, query) &&
    (!tier || (tier === 'unlimited' || tier === 'expired' ? subscriptionTier(user.subscription) : user.subscription.tier) === tier))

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
          <p className="text-default-500">显示 {users.length} / {data?.users.length ?? 0} 个用户</p>
        </div>
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <Input className="max-w-xs" label="搜索用户" placeholder="用户 ID、姓名、邮箱" value={query} onValueChange={setQuery} />
          <select aria-label="筛选订阅等级" className={selectClass} value={tier} onChange={event => setTier(event.target.value)}>
            <option value="">全部订阅等级</option>
            {Object.entries(tierOptions).map(([key, [label]]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </div>
        {error && <p role="alert" className="mb-4 text-danger">{error.message}</p>}

        <div className="overflow-x-auto">
        <Table aria-label="用户列表">
          <TableHeader>
            <TableColumn>ID</TableColumn>
            <TableColumn>用户名</TableColumn>
            <TableColumn>昵称</TableColumn>
            <TableColumn>邮箱</TableColumn>
            <TableColumn>平台绑定</TableColumn>
            <TableColumn>状态</TableColumn>
            <TableColumn>角色</TableColumn>
            <TableColumn>批次</TableColumn>
            <TableColumn>词条</TableColumn>
            <TableColumn>注册时间</TableColumn>
            <TableColumn>订阅计划</TableColumn><TableColumn>到期时间</TableColumn>
            <TableColumn>今日用量（联想 / 润色）</TableColumn><TableColumn>本月用量（联想 / 润色）</TableColumn>
            <TableColumn>累计消耗（联想 / 润色）</TableColumn><TableColumn>操作</TableColumn>
          </TableHeader>
          <TableBody emptyContent="没有符合条件的用户">
            {users.map((user) => {
              const isRoot = user.roles.some(r => r.value === 'R:ROOT')
              const isManager = user.roles.some(r => r.value === 'R:MANAGER')
              return (
                <TableRow key={user.id}>
                  <TableCell>{user.id}</TableCell>
                  <TableCell>{user.name}</TableCell>
                  <TableCell>{user.nickname || '-'}</TableCell>
                  <TableCell>{user.email || '-'}</TableCell>
                  <TableCell>
                    <div className="max-w-40 break-all text-xs">
                      {user.qqId && <div>QQ {user.qqId}</div>}
                      {user.telegramId && <div>TG {user.telegramId}</div>}
                      {!user.qqId && !user.telegramId && '-'}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Chip color={getStatusColor(user.status)} variant="flat" size="sm">
                      {getStatusText(user.status)}
                    </Chip>
                  </TableCell>
                  <TableCell>
                    {isRoot ? (
                      <Chip color="danger" variant="flat" size="sm">初始管理员</Chip>
                    ) : isManager ? (
                      <Chip color="primary" variant="flat" size="sm">管理员</Chip>
                    ) : (
                      <span className="text-default-400 text-sm">普通用户</span>
                    )}
                  </TableCell>
                  <TableCell>{user._count.batches}</TableCell>
                  <TableCell>{user._count.pullRequests}</TableCell>
                  <TableCell>
                    {new Date(user.createAt).toLocaleDateString('zh-CN')}
                  </TableCell>
                  <TableCell><PlanChip subscription={user.subscription} /></TableCell>
                  <TableCell>{dateText(user.subscription.expiresAt)}</TableCell>
                  <TableCell>{user.aiUsage.todayPredict} / {user.aiUsage.todayTransform}</TableCell>
                  <TableCell>{user.aiUsage.monthPredict} / {user.aiUsage.monthTransform}</TableCell>
                  <TableCell>
                    <div>{user.aiUsage.totalPredict} / {user.aiUsage.totalTransform}</div>
                    <div className="text-xs text-default-500">{user.aiUsage.totalTokens.toLocaleString('zh-CN')} Token</div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Button className="mr-2" size="sm" variant="flat" onPress={() => {
                      setSelected(user)
                      dialog.current?.showModal()
                    }}>计划与用量</Button>
                    {isRootAdmin && !isRoot && (
                      <Button
                        size="sm"
                        variant="flat"
                        color={isManager ? 'danger' : 'primary'}
                        isLoading={togglingId === user.id}
                        onPress={() => handleToggleManager(user)}
                      >
                        {isManager ? '移除管理员' : '设为管理员'}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
        </div>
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
