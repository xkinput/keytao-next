'use client'

import { useState, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import {
  Card,
  CardBody,
  CardHeader,
  Button,
  Chip,
  RadioGroup,
  Radio
} from '@/lib/heroui-compat'
import { RefreshCw } from 'lucide-react'
import { useAPI } from '@/lib/hooks/useSWR'
import { usePageFilterStore } from '@/lib/store/pageFilter'
import AdminBatchCardSkeleton from '@/app/components/AdminBatchCardSkeleton'
import { ADMIN_BATCH_STATUS, normalizeAdminBatchFilter } from '@/lib/constants/adminBatchStatus'

interface Batch {
  id: string
  description: string | null
  reviewStatus: keyof typeof ADMIN_BATCH_STATUS
  createAt: string
  creator: {
    id: number
    name: string
    nickname: string | null
  }
  approvedCount: number
  rejectedCount: number
  pendingCount: number
  totalCount: number
}

interface BatchList {
  batches: Batch[]
  pagination: { page: number; pageSize: number; total: number; totalPages: number }
}

export default function AdminBatchesPage() {
  const router = useRouter()
  const { getFilter, setFilter } = usePageFilterStore()
  const [statusFilter, setStatusFilter] = useState(() =>
    normalizeAdminBatchFilter(getFilter('/admin/batches', 'Submitted'))
  )
  const [page, setPage] = useState(1)

  // Handle status change
  const handleStatusChange = useCallback((newStatus: string) => {
    const status = normalizeAdminBatchFilter(newStatus)
    setStatusFilter(status)
    setFilter('/admin/batches', status)
    setPage(1)
  }, [setFilter])

  const { data, error, isLoading, mutate } = useAPI<BatchList>(
    `/api/admin/batches?status=${statusFilter}&page=${page}`,
    { keepPreviousData: false }
  )

  const showSkeleton = isLoading && !data
  const batches = data?.batches ?? []
  const pagination = data?.pagination

  return (
    <div className="min-h-screen">
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="mb-6">
          <div className="flex justify-between items-center mb-4">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h1 className="text-3xl font-bold">批次审核</h1>
              <p role="status" className="text-small text-default-500">
                {pagination && !error ? `共 ${pagination.total} 条` : null}
              </p>
            </div>
            <Button
              isIconOnly
              aria-label="刷新批次列表"
              variant="flat"
              size="sm"
              onPress={() => mutate()}
            >
              <RefreshCw className="w-4 h-4" />
            </Button>
          </div>

          <RadioGroup
            label="状态筛选"
            value={statusFilter}
            onValueChange={handleStatusChange}
            orientation="horizontal"
            className="mb-4 max-sm:flex-wrap max-lg:pointer-coarse:[&_[data-slot=radio]]:relative max-lg:pointer-coarse:[&_[data-slot=radio]]:min-h-11 max-lg:pointer-coarse:[&_[data-slot=radio]]:min-w-11 max-lg:pointer-coarse:[&_[data-slot=radio-content]]:after:absolute max-lg:pointer-coarse:[&_[data-slot=radio-content]]:after:inset-0"
          >
            <Radio value="Submitted">{ADMIN_BATCH_STATUS.Submitted.label}</Radio>
            <Radio value="Reviewed">{ADMIN_BATCH_STATUS.Reviewed.label}</Radio>
            <Radio value="Published">{ADMIN_BATCH_STATUS.Published.label}</Radio>
          </RadioGroup>
        </div>

        <div className="grid grid-cols-1 gap-4 transition-opacity duration-300 md:grid-cols-2" style={{ opacity: showSkeleton ? 0.6 : 1 }}>
          {error ? (
            <Card className="col-span-full">
              <CardBody className="text-center py-12">
                <p className="text-danger mb-4">加载失败</p>
                <p className="text-default-500">{error.message}</p>
              </CardBody>
            </Card>
          ) : showSkeleton ? (
            Array.from({ length: 3 }).map((_, i) => (
              <AdminBatchCardSkeleton key={i} />
            ))
          ) : batches.length === 0 ? (
            <Card className="col-span-full">
              <CardBody className="text-center py-12">
                <p className="text-default-500">暂无{ADMIN_BATCH_STATUS[statusFilter].label}的批次</p>
              </CardBody>
            </Card>
          ) : (
            batches.map((batch) => (
              <Card key={batch.id} isPressable onPress={() => router.push(`/admin/batches/${batch.id}`)}>
                <CardHeader className="flex justify-between items-start">
                  <div className="min-w-0 flex-1">
                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      <h3 className="min-w-0 wrap-anywhere text-lg font-semibold">
                        {batch.description || '未命名批次'}
                      </h3>
                      <Chip
                        color={ADMIN_BATCH_STATUS[batch.reviewStatus].color}
                        size="sm"
                        variant="flat"
                        title={batch.reviewStatus === 'Published' ? '已同步到 GitHub' : undefined}
                      >
                        {ADMIN_BATCH_STATUS[batch.reviewStatus].label}
                      </Chip>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-small text-default-500">
                      <span className="min-w-0 wrap-anywhere">
                        创建者: {batch.creator.nickname || batch.creator.name}
                      </span>
                      <span>
                        修改数: {batch.totalCount}
                      </span>
                      <span>
                        创建时间: {new Date(batch.createAt).toLocaleString('zh-CN')}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-small">
                      <span className="text-success">通过 {batch.approvedCount}</span>
                      <span className="text-danger">拒绝 {batch.rejectedCount}</span>
                      {batch.pendingCount > 0 && <span className="text-default-500">待审核 {batch.pendingCount}</span>}
                    </div>
                  </div>
                </CardHeader>
              </Card>
            ))
          )}
        </div>
        {pagination && !error && pagination.totalPages > 1 && (
          <nav aria-label="批次分页" className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Button variant="flat" isDisabled={pagination.page <= 1} onPress={() => setPage(pagination.page - 1)}>
              上一页
            </Button>
            <span role="status" className="text-small text-default-500">
              第 {pagination.page} / {pagination.totalPages} 页
            </span>
            <Button variant="flat" isDisabled={pagination.page >= pagination.totalPages} onPress={() => setPage(pagination.page + 1)}>
              下一页
            </Button>
          </nav>
        )}
      </main>
    </div>
  )
}
