'use client'

import { memo } from 'react'
import Link from 'next/link'
import {
  Card,
  CardBody,
  CardHeader,
  Divider
} from '@/lib/heroui-compat'
import { IconAlertTriangle, IconArrowRight, IconCalendarClock, IconCirclePlus, IconFilePencil, IconPencil, IconTrash, IconUser } from '@tabler/icons-react'
import BatchActionsDropdown from './BatchActionsDropdown'
import BatchStatusSummary, { type BatchSummaryFields } from './BatchStatusSummary'
import { batchTitle } from '@/lib/batchDescription'

interface BatchCardProps {
  batch: BatchSummaryFields & {
    id: string
    description: string
    status: 'Draft' | 'Submitted' | 'Approved' | 'Rejected'
    itemReviewStarted?: boolean
    contentVersion?: number
    rejectionRead?: boolean
    createAt: string
    creator: {
      id: number
      name: string
      nickname: string | null
    }
    sourceIssue?: {
      id: number
      title: string
    }
    pullRequests: Array<{
      id: number
      status: string
      hasConflict: boolean
      action: 'Create' | 'Change' | 'Delete'
      code: string | null
      word: string | null
      oldWord?: string | null
      conflictInfo?: {
        hasConflict: boolean
        impact?: string
        suggestions?: Array<{
          action: string
          word?: string
          reason: string
        }>
      }
    }>
    _count: {
      pullRequests: number
    }
  }
  href: string
  refresh: () => void
}

function BatchCard({ batch, href, refresh }: BatchCardProps) {

  const getActionIcon = (action: string) => {
    switch (action) {
      case 'Create': return <IconCirclePlus aria-hidden="true" className="h-3.5 w-3.5" />
      case 'Change': return <IconPencil aria-hidden="true" className="h-3.5 w-3.5" />
      case 'Delete': return <IconTrash aria-hidden="true" className="h-3.5 w-3.5" />
      default: return <IconFilePencil aria-hidden="true" className="h-3.5 w-3.5" />
    }
  }

  const getActionStyle = (action: string) => {
    switch (action) {
      case 'Create': return 'bg-success-50 text-success'
      case 'Change': return 'bg-warning-50 text-warning'
      case 'Delete': return 'bg-danger-50 text-danger'
      default: return 'text-default-500'
    }
  }

  const hasConflicts = batch.pullRequests.some(pr => pr.hasConflict) ||
    (batch._count.pullRequests > 0 && batch.pullRequests.some(pr => pr.conflictInfo?.hasConflict))
  const markRejectedReadVersion = batch.status === 'Rejected' && batch.rejectionRead === false
    ? batch.contentVersion
    : undefined

  return (
    <Card className="group interactive-lift overflow-hidden border-default-200/80 bg-content1/90 shadow-none hover:border-default-300 hover:bg-content1 hover:shadow-[0_18px_42px_hsl(var(--shadow-color)/0.06)]">
      <CardHeader className="flex flex-col gap-3 p-4 md:flex-row md:items-start md:justify-between md:p-5">
        <Link href={href} className="min-w-0 flex-1 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-primary/30">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="text-[15px] font-semibold tracking-normal text-foreground group-hover:underline group-hover:decoration-default-400 group-hover:underline-offset-4 max-sm:line-clamp-2 max-sm:wrap-anywhere sm:truncate" title={batchTitle(batch.description) || '未命名批次'}>
              {batchTitle(batch.description) || '未命名批次'}
            </h3>
            {hasConflicts && (
              <span title="存在冲突" role="img" aria-label="存在冲突" className="shrink-0 rounded-md bg-warning-50 p-1 text-warning">
                <IconAlertTriangle aria-hidden="true" size={14} />
              </span>
            )}
          </div>
          {batch.sourceIssue && (
            <p className="mt-1 truncate text-xs text-default-500">
              关联 #{batch.sourceIssue.id} {batch.sourceIssue.title}
            </p>
          )}
        </Link>

        <div className="flex w-full shrink-0 items-center justify-between gap-2 md:w-auto md:justify-end">
          <div className="flex flex-wrap items-center gap-2 text-xs text-default-500">
            <BatchStatusSummary batch={batch} />
            <div className="flex items-center gap-1 rounded-md bg-content2/75 px-2 py-1" title="修改数量">
              <IconFilePencil aria-hidden="true" size={14} />
              <span>{batch._count.pullRequests}</span>
            </div>
            <div className="flex items-center gap-1 rounded-md bg-content2/75 px-2 py-1" title="创建者">
              <IconUser aria-hidden="true" size={14} />
              <span className="max-w-20 truncate">{batch.creator.nickname || batch.creator.name}</span>
            </div>
            <div className="flex items-center gap-1 rounded-md bg-content2/75 px-2 py-1" title="创建时间">
              <IconCalendarClock aria-hidden="true" size={14} />
              <span>{new Date(batch.createAt).toLocaleDateString()}</span>
            </div>
          </div>

          {!batch.itemReviewStarted || markRejectedReadVersion !== undefined ? (
            <BatchActionsDropdown
              batchId={batch.id}
              status={batch.status}
              creatorId={batch.creator.id}
              itemReviewStarted={batch.itemReviewStarted}
              markRejectedReadVersion={markRejectedReadVersion}
              onSuccess={refresh}
            />
          ) : null}
        </div>
      </CardHeader>

      <Divider className="opacity-55" />

      <Link href={href}>
        <CardBody className="cursor-pointer px-4 py-3 md:px-5">
          {batch.pullRequests.length > 0 ? (
            <div className="space-y-1.5">
              {batch.pullRequests.slice(0, 3).map((pr) => (
                <div key={pr.id} className="flex min-h-9 items-center gap-2 rounded-md bg-content2/55 px-2.5 py-1.5 text-sm transition-colors group-hover:bg-content2/75">
                  <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${getActionStyle(pr.action)}`}>
                    {getActionIcon(pr.action)}
                  </span>
                  <span className="min-w-15 max-w-20 font-mono text-[13px] text-default-600 max-sm:max-w-28 max-sm:wrap-anywhere sm:truncate" title={pr.code || ''}>{pr.code}</span>
                  <div className="flex-1 min-w-0 truncate">
                    {pr.action === 'Delete' ? (
                      <span className="text-danger line-through opacity-70">{pr.word}</span>
                    ) : pr.action === 'Change' ? (
                      <span className="flex items-center gap-1">
                        <span className="opacity-60">{pr.oldWord}</span>
                        <IconArrowRight aria-hidden="true" className="h-3 w-3 text-default-400" />
                        <span className="text-warning-600 dark:text-warning">{pr.word}</span>
                      </span>
                    ) : (
                      <span className="text-success-600 dark:text-success">{pr.word}</span>
                    )}
                  </div>
                  {pr.hasConflict && (
                    <span title="存在冲突" role="img" aria-label="存在冲突">
                      <IconAlertTriangle aria-hidden="true" className="w-3 h-3 text-warning" />
                    </span>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded-md border border-dashed border-default-200 bg-content2/40 px-3 py-3 text-sm text-default-500">
              暂无修改内容
            </div>
          )}
        </CardBody>
      </Link>
    </Card>
  )
}

export default memo(BatchCard)
