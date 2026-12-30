'use client'

import { useState } from 'react'
import {
  Card,
  CardBody,
  CardHeader,
  Button,
  Chip,
  Progress,
  Table,
  TableHeader,
  TableColumn,
  TableBody,
  TableRow,
  TableCell,
  Pagination,
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Link,
  Skeleton,
  Input,
} from '@/lib/heroui-compat'
import { IconRefresh, IconTag } from '@tabler/icons-react'
import { useAPI } from '@/lib/hooks/useSWR'
import { useAuthStore } from '@/lib/store/auth'
import { format } from 'date-fns'
import { zhCN } from 'date-fns/locale'
import { SyncProgressModal } from '@/app/components/SyncProgressModal'
import { batchTitle } from '@/lib/batchDescription'

interface SyncTask {
  id: string
  status: 'Pending' | 'Running' | 'Completed' | 'Failed' | 'Cancelled'
  progress: number
  message: string | null
  error: string | null
  githubPrUrl: string | null
  createAt: string
  startedAt: string | null
  completedAt: string | null
  batches: Array<{
    id: string
    description: string
    stats: {
      add: number
      change: number
      delete: number
    }
    creator: {
      id: number
      name: string
    }
    totalPullRequests: number
  }>
  totalStats: {
    add: number
    change: number
    delete: number
    total: number
  }
}

interface TasksResponse {
  tasks: SyncTask[]
  pagination: {
    page: number
    pageSize: number
    total: number
    totalPages: number
  }
}

interface StatsResponse {
  totalPhrases: number
  totalIssues: number
  totalUsers: number
  totalPullRequests: number
  pendingSyncBatches: number
}

export default function SyncPage() {
  const { token } = useAuthStore()
  const [currentPage, setCurrentPage] = useState(1)
  const [isSyncModalOpen, setIsSyncModalOpen] = useState(false)
  const [retryTaskId, setRetryTaskId] = useState<string | undefined>(undefined)
  const [selectedTask, setSelectedTask] = useState<SyncTask | null>(null)
  const [isBatchModalOpen, setIsBatchModalOpen] = useState(false)
  const [cancellingTaskId, setCancellingTaskId] = useState<string | null>(null)
  const [newTagName, setNewTagName] = useState('')
  const [newTagMessage, setNewTagMessage] = useState('')
  const [isPublishingTag, setIsPublishingTag] = useState(false)
  const [tagError, setTagError] = useState<string | null>(null)
  const [tagSuccess, setTagSuccess] = useState<string | null>(null)

  // Get sync tasks with pagination (public access, no auth required)
  const {
    data: tasksData,
    error: tasksError,
    isLoading,
    mutate,
  } = useAPI<TasksResponse>(
    `/api/sync-to-github/tasks?page=${currentPage}&pageSize=10`,
    { withAuth: false }
  )

  // Get stats including pending sync batches count
  const { data: statsData, mutate: mutateStats } = useAPI<StatsResponse>(
    token ? '/api/admin/stats' : null
  )
  const isAdmin = !!statsData

  // Get latest tag (admin only)
  const { data: tagData, mutate: mutateTag } = useAPI<{
    success: boolean
    latestTag: string | null
    latestCommit: { sha: string; message: string; date: string; author: string } | null
  }>(
    isAdmin ? '/api/admin/github/tags' : null
  )

  const handlePublishTag = async () => {
    if (!newTagName.trim()) return
    setTagError(null)
    setTagSuccess(null)
    setIsPublishingTag(true)
    try {
      const payload: { tagName: string; message?: string } = {
        tagName: newTagName.trim(),
      }
      if (newTagMessage.trim()) {
        payload.message = newTagMessage.trim()
      }
      const res = await fetch('/api/admin/github/tags', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      })
      const result = await res.json()
      if (!res.ok || !result.success) {
        throw new Error(result.error || '发布失败')
      }
      const notify = result.notification as
        | { sent?: boolean; status?: string; reason?: string }
        | undefined
      if (notify?.sent) {
        setTagSuccess(`Tag ${result.tagName} 已推送到 GitHub，喵喵已发布群公告`)
      } else if (notify?.status === 'skipped') {
        setTagSuccess(
          `Tag ${result.tagName} 已推送到 GitHub（未发送群公告：${notify.reason || '未配置'}）`
        )
      } else if (notify?.status === 'failed') {
        setTagSuccess(
          `Tag ${result.tagName} 已推送到 GitHub（群公告发送失败：${notify.reason || '未知错误'}）`
        )
      } else {
        setTagSuccess(`Tag ${result.tagName} 已成功推送到 GitHub`)
      }
      setNewTagName('')
      setNewTagMessage('')
      mutateTag()
    } catch (err) {
      setTagError(err instanceof Error ? err.message : '发布失败')
    } finally {
      setIsPublishingTag(false)
    }
  }

  // Get running task (if any)
  const runningTask = tasksData?.tasks?.find(
    (task) => task.status === 'Running' || task.status === 'Pending'
  )

  const showSkeleton = isLoading && !tasksData

  const handleTriggerSync = () => {
    setIsSyncModalOpen(true)
  }

  const handleSyncComplete = () => {
    // Refresh task list and stats
    mutate()
    mutateStats()
  }

  const getStatusChip = (status: SyncTask['status']) => {
    const config = {
      Pending: { color: 'warning' as const, text: '等待中' },
      Running: { color: 'primary' as const, text: '运行中' },
      Completed: { color: 'success' as const, text: '已完成' },
      Failed: { color: 'danger' as const, text: '失败' },
      Cancelled: { color: 'default' as const, text: '已取消' },
    }
    const { color, text } = config[status]
    return <Chip color={color}>{text}</Chip>
  }

  const formatDate = (date: string | null) => {
    if (!date) return '-'
    return format(new Date(date), 'yyyy-MM-dd HH:mm:ss', { locale: zhCN })
  }

  const handleOpenBatchModal = (task: SyncTask) => {
    setSelectedTask(task)
    setIsBatchModalOpen(true)
  }

  const handleCloseBatchModal = () => {
    setIsBatchModalOpen(false)
    setTimeout(() => setSelectedTask(null), 300)
  }

  const handleCancelTask = async (taskId: string, taskProgress: number) => {
    // Show confirmation with warning based on progress
    const needsCleanup = taskProgress >= 70
    const warningMessage = needsCleanup
      ? '任务正在进行文件提交，取消后可能需要手动清理 GitHub 上的分支。\n\n确定要取消吗？'
      : '确定要取消这个同步任务吗？'

    if (!confirm(warningMessage)) {
      return
    }

    setCancellingTaskId(taskId)

    try {
      const response = await fetch(`/api/admin/sync-to-github/cancel/${taskId}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      })

      const result = await response.json()

      if (!response.ok || !result.success) {
        throw new Error(result.error || '取消任务失败')
      }

      // Show cleanup note if needed
      if (result.needsCleanup && result.cleanupNote) {
        alert(`任务已取消\n\n⚠️ ${result.cleanupNote}`)
      }

      // Refresh task list
      mutate()
      mutateStats()
    } catch (error) {
      alert(error instanceof Error ? error.message : '取消任务失败')
    } finally {
      setCancellingTaskId(null)
    }
  }

  const handleRetryTask = (taskId: string) => {
    // Open sync progress modal in retry mode
    setRetryTaskId(taskId)
    setIsSyncModalOpen(true)
  }

  const syncTableColumns = [
    '任务 ID',
    '状态',
    '进度',
    '创建时间',
    '完成时间',
    '批次数',
    '操作',
  ]

  return (
    <div className="min-h-screen">
      <div>
        <main className="app-container py-8 md:py-10">
          <div className="mb-7 flex flex-col gap-5 md:flex-row md:items-end md:justify-between" data-motion="fade-up">
            <div className="max-w-3xl">
              <p className="page-kicker">同步发布</p>
              <h1 className="page-title">GitHub 同步管理</h1>
              <p className="mt-3 text-base text-default-500">查看公开发布记录，管理员可发起同步和发布 tag。</p>
            </div>
            <div className="flex flex-wrap items-center gap-2 md:pb-1">
              {statsData && isAdmin && (
                <div className="flex h-10 items-center gap-2 rounded-md border border-default-200 bg-content1 px-3">
                  <span className="text-sm text-default-600">待同步批次:</span>
                  <Chip
                    color={statsData.pendingSyncBatches > 0 ? "warning" : "default"}
                    variant="flat"
                    size="sm"
                  >
                    {statsData.pendingSyncBatches > 0 ? `${statsData.pendingSyncBatches} 个` : '无'}
                  </Chip>
                </div>
              )}
              <Button
                isIconOnly
                variant="flat"
                size="sm"
                onPress={() => {
                  mutate()
                  mutateStats()
                }}
                aria-label="刷新同步任务"
                className="h-10 w-10"
              >
                <IconRefresh aria-hidden="true" className="w-4 h-4" />
              </Button>
              {isAdmin && (
                <Button
                  color="primary"
                  onPress={handleTriggerSync}
                  isDisabled={!!runningTask}
                  className="h-10 px-4"
                >
                  {statsData && statsData.pendingSyncBatches > 0
                    ? '同步到 GitHub'
                    : '手动完整同步'}
                </Button>
              )}
            </div>
          </div>

          {/* Publish GitHub Tag (admin only) */}
          {isAdmin && (
            <Card className="mb-6">
              <CardHeader className="flex items-center gap-2">
                <IconTag aria-hidden="true" className="w-5 h-5" />
                <h2 className="text-xl font-semibold">发布 GitHub Tag</h2>
              </CardHeader>
              <CardBody className="space-y-4">
                <div className="flex items-center gap-3">
                  <span className="text-sm text-default-600 shrink-0">当前最新 Tag:</span>
                  {tagData === undefined ? (
                    <Skeleton className="h-5 w-20 rounded-lg" />
                  ) : (
                    <Chip color="primary" variant="flat" size="sm">
                      {tagData?.latestTag ?? '暂无'}
                    </Chip>
                  )}
                </div>
                <div className="flex items-start gap-2 text-sm text-default-500">
                  <span className="shrink-0">将基于 commit:</span>
                  {tagData === undefined ? (
                    <Skeleton className="h-4 w-64 rounded-lg" />
                  ) : tagData?.latestCommit ? (
                    <div className="flex flex-col gap-0.5">
                      <div className="flex items-center gap-2">
                        <code className="text-xs bg-default-100 px-1.5 py-0.5 rounded">
                          {tagData.latestCommit.sha.slice(0, 7)}
                        </code>
                        <span className="truncate max-w-xs">{tagData.latestCommit.message}</span>
                      </div>
                      <span className="text-xs text-default-400">
                        {tagData.latestCommit.author && `${tagData.latestCommit.author} · `}
                        {tagData.latestCommit.date
                          ? format(new Date(tagData.latestCommit.date), 'yyyy-MM-dd HH:mm:ss', { locale: zhCN })
                          : ''}
                      </span>
                    </div>
                  ) : null}
                </div>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                  <Input
                    className="sm:max-w-[180px]"
                    size="sm"
                    placeholder="v1.4.11"
                    label="新 Tag 名称"
                    value={newTagName}
                    onValueChange={(v: string) => {
                      setNewTagName(v)
                      setTagError(null)
                      setTagSuccess(null)
                    }}
                    isInvalid={!!tagError}
                    errorMessage={tagError ?? undefined}
                    description="格式: v[major].[minor].[patch]"
                  />
                  <Input
                    className="sm:max-w-sm"
                    size="sm"
                    placeholder="可选，同步附在喵喵群公告中"
                    label="更新说明（可选）"
                    maxLength={200}
                    value={newTagMessage}
                    onValueChange={(v: string) => {
                      setNewTagMessage(v)
                      setTagError(null)
                      setTagSuccess(null)
                    }}
                    description="推送后将自动触发喵喵发群公告"
                  />
                  <Button
                    color="primary"
                    className="sm:mt-6 shrink-0"
                    isLoading={isPublishingTag}
                    isDisabled={!newTagName.trim()}
                    onPress={handlePublishTag}
                  >
                    发布并群公告
                  </Button>
                </div>
                {tagSuccess && (
                  <p className="text-sm text-success">{tagSuccess}</p>
                )}
              </CardBody>
            </Card>
          )}

          {/* Manual sync info card */}
          {isAdmin && statsData && statsData.pendingSyncBatches === 0 && !runningTask && (
            <Card className="mb-6 border-primary-200 bg-primary-50/50 dark:bg-primary-900/10">
              <CardBody className="py-4">
                <p className="text-sm text-default-700">
                  当前没有待审批的批次。点击「手动完整同步」可以将词库的当前完整状态同步到 GitHub（适用于修复同步问题或更新配置）。
                </p>
              </CardBody>
            </Card>
          )}

          {/* Current Sync Status */}
          {runningTask && (
            <Card className="mb-6">
              <CardHeader>
                <h2 className="text-xl font-semibold">当前同步状态</h2>
              </CardHeader>
              <CardBody>
                <div className="space-y-4">
                  <div className="flex items-center gap-4">
                    <span className="text-sm text-default-600">任务 ID:</span>
                    <code className="text-sm">{runningTask.id}</code>
                    {getStatusChip(runningTask.status)}
                  </div>

                  {runningTask.status === 'Running' && (
                    <div>
                      <div className="flex justify-between mb-2">
                        <span className="text-sm text-default-600">同步进度</span>
                        <span className="text-sm font-semibold">{runningTask.progress}%</span>
                      </div>
                      <Progress
                        value={runningTask.progress}
                        color="primary"
                        className="max-w-full"
                      />
                    </div>
                  )}

                  {runningTask.message && (
                    <div>
                      <span className="text-sm text-default-600">当前消息:</span>
                      <p className="text-sm mt-1">{runningTask.message}</p>
                    </div>
                  )}

                  <div className="flex items-center gap-4">
                    <span className="text-sm text-default-600">创建时间:</span>
                    <span className="text-sm">{formatDate(runningTask.createAt)}</span>
                  </div>

                  {runningTask.startedAt && (
                    <div className="flex items-center gap-4">
                      <span className="text-sm text-default-600">开始时间:</span>
                      <span className="text-sm">{formatDate(runningTask.startedAt)}</span>
                    </div>
                  )}

                  {runningTask.batches.length > 0 && (
                    <div>
                      <div className="flex items-center gap-2 mb-2">
                        <span className="text-sm text-default-600">包含批次:</span>
                        {runningTask.totalStats && runningTask.totalStats.total > 0 && (
                          <span className="text-xs text-default-500">
                            (共 {runningTask.totalStats.total} 个修改)
                          </span>
                        )}
                      </div>
                      <div className="mt-2 space-y-2">
                        {runningTask.batches.map((batch) => (
                          <div key={batch.id} className="flex items-center gap-2">
                            <span className="text-sm">• {batchTitle(batch.description)}</span>
                            {batch.stats && batch.totalPullRequests > 0 && (
                              <div className="flex gap-1">
                                {batch.stats.add > 0 && (
                                  <Chip size="sm" color="success" variant="flat" className="text-xs">
                                    +{batch.stats.add}
                                  </Chip>
                                )}
                                {batch.stats.change > 0 && (
                                  <Chip size="sm" color="warning" variant="flat" className="text-xs">
                                    ~{batch.stats.change}
                                  </Chip>
                                )}
                                {batch.stats.delete > 0 && (
                                  <Chip size="sm" color="danger" variant="flat" className="text-xs">
                                    -{batch.stats.delete}
                                  </Chip>
                                )}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </CardBody>
            </Card>
          )}

          {/* Sync History */}
          <Card>
            <CardHeader>
              <h2 className="text-xl font-semibold">同步历史</h2>
            </CardHeader>
            <CardBody>
              {showSkeleton ? (
                <Table aria-label="同步任务历史">
                  <TableHeader>
                    {syncTableColumns.map((column, index) => (
                      <TableColumn key={index}>{column}</TableColumn>
                    ))}
                  </TableHeader>
                  <TableBody>
                    {Array.from({ length: 5 }).map((_, i) => (
                      <TableRow key={`skeleton-${i}`}>
                        {Array.from({ length: 7 }).map((_, j) => (
                          <TableCell key={j}>
                            <Skeleton className="h-4 w-full rounded-lg" />
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : tasksError ? (
                <div className="text-center py-12">
                  <p className="text-danger mb-4">加载失败</p>
                  <Button
                    color="primary"
                    variant="flat"
                    onPress={() => mutate()}
                  >
                    重试
                  </Button>
                </div>
              ) : tasksData && tasksData.tasks && tasksData.tasks.length > 0 ? (
                <Table aria-label="同步任务历史">
                  <TableHeader>
                    {syncTableColumns.map((column, index) => (
                      <TableColumn key={index}>{column}</TableColumn>
                    ))}
                  </TableHeader>
                  <TableBody>
                    {tasksData.tasks.map((task) => (
                      <TableRow key={task.id}>
                        <TableCell>
                          <code className="text-xs">{task.id.slice(0, 8)}...</code>
                        </TableCell>
                        <TableCell>{getStatusChip(task.status)}</TableCell>
                        <TableCell>
                          {task.status === 'Running' || task.status === 'Completed' ? (
                            <span>{task.progress}%</span>
                          ) : (
                            '-'
                          )}
                        </TableCell>
                        <TableCell>
                          <span className="text-xs">{formatDate(task.createAt)}</span>
                        </TableCell>
                        <TableCell>
                          <span className="text-xs">{formatDate(task.completedAt)}</span>
                        </TableCell>
                        <TableCell>
                          {task.batches.length > 0 ? (
                            <div className="flex flex-col gap-1">
                              <Button
                                size="sm"
                                variant="light"
                                color="primary"
                                onPress={() => handleOpenBatchModal(task)}
                              >
                                {task.batches.length} 个批次
                              </Button>
                              {task.totalStats && task.totalStats.total > 0 && (
                                <span className="text-xs text-default-500">
                                  共 {task.totalStats.total} 个修改
                                </span>
                              )}
                            </div>
                          ) : (
                            <Chip size="sm" variant="flat" color="default">
                              手动完整同步
                            </Chip>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="flex gap-2">
                            {task.githubPrUrl && (
                              <Button
                                size="sm"
                                variant="light"
                                color="primary"
                                as="a"
                                href={task.githubPrUrl}
                                target="_blank"
                              >
                                查看 PR
                              </Button>
                            )}
                            {task.error && (
                              <Button
                                size="sm"
                                variant="light"
                                color="danger"
                                onPress={() => alert(task.error)}
                              >
                                查看错误
                              </Button>
                            )}
                            {(task.status === 'Pending' || task.status === 'Running') && isAdmin && (
                              <Button
                                size="sm"
                                variant="light"
                                color="warning"
                                onPress={() => handleCancelTask(task.id, task.progress)}
                                isLoading={cancellingTaskId === task.id}
                              >
                                取消
                              </Button>
                            )}
                            {(task.status === 'Failed' || task.status === 'Cancelled') && isAdmin && (
                              <Button
                                size="sm"
                                variant="light"
                                color="success"
                                onPress={() => handleRetryTask(task.id)}
                              >
                                重试
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <div className="text-center py-12 text-default-400">暂无同步历史</div>
              )}

              {tasksData && tasksData.pagination.totalPages > 1 && (
                <div className="flex justify-center mt-6">
                  <Pagination
                    total={tasksData.pagination.totalPages}
                    page={currentPage}
                    onChange={setCurrentPage}
                  />
                </div>
              )}
            </CardBody>
          </Card>

          {/* Batch Modal */}
          <Modal
            isOpen={isBatchModalOpen}
            onClose={handleCloseBatchModal}
            size="2xl"
            scrollBehavior="inside"
          >
            <ModalContent>
              <ModalHeader className="flex flex-col gap-1">
                <h3 className="text-lg font-semibold">包含的批次</h3>
                {selectedTask && (
                  <p className="text-sm text-default-500 font-normal">
                    任务 ID: {selectedTask.id.slice(0, 8)}...
                  </p>
                )}
              </ModalHeader>
              <ModalBody>
                {selectedTask && selectedTask.batches.length > 0 ? (
                  <div className="space-y-3">
                    {selectedTask.batches.map((batch, index) => (
                      <Card key={batch.id} className="border-1 border-default-200 shadow-sm">
                        <CardBody className="py-3">
                          <div className="flex items-start justify-between gap-4">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 mb-1">
                                <span className="text-xs text-default-500">
                                  批次 #{index + 1}
                                </span>
                                <code className="text-xs text-default-400">
                                  {batch.id.slice(0, 8)}...
                                </code>
                                <span className="text-xs text-default-500">
                                  {batch.creator.name || batch.creator.id}
                                </span>
                              </div>
                              <p className="text-sm font-medium text-default-700 mb-2">
                                {batchTitle(batch.description) || '无描述'}
                              </p>
                              {batch.stats && batch.totalPullRequests > 0 && (
                                <div className="flex flex-wrap gap-2 text-xs">
                                  {batch.stats.add > 0 && (
                                    <Chip size="sm" color="success" variant="flat">
                                      +{batch.stats.add} 添加
                                    </Chip>
                                  )}
                                  {batch.stats.change > 0 && (
                                    <Chip size="sm" color="warning" variant="flat">
                                      ~{batch.stats.change} 修改
                                    </Chip>
                                  )}
                                  {batch.stats.delete > 0 && (
                                    <Chip size="sm" color="danger" variant="flat">
                                      -{batch.stats.delete} 删除
                                    </Chip>
                                  )}
                                  <span className="text-default-500 self-center">
                                    (共 {batch.totalPullRequests} 个)
                                  </span>
                                </div>
                              )}
                            </div>
                            <Button
                              as={Link}
                              href={`/batch/${batch.id}`}
                              size="sm"
                              color="primary"
                              variant="flat"
                              className="shrink-0"
                            >
                              查看详情
                            </Button>
                          </div>
                        </CardBody>
                      </Card>
                    ))}
                  </div>
                ) : (
                  <div className="text-center py-8 text-default-400">
                    该任务没有关联的批次
                  </div>
                )}
              </ModalBody>
              <ModalFooter>
                <Button color="default" variant="light" onPress={handleCloseBatchModal}>
                  关闭
                </Button>
              </ModalFooter>
            </ModalContent>
          </Modal>

          {/* Sync Progress Modal */}
          <SyncProgressModal
            isOpen={isSyncModalOpen}
            onClose={() => {
              setIsSyncModalOpen(false)
              setRetryTaskId(undefined)
            }}
            token={token || ''}
            onComplete={handleSyncComplete}
            retryTaskId={retryTaskId}
          />
        </main>
      </div>
    </div>
  )
}
