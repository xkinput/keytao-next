'use client'

import { useState } from 'react'
import { Button, Chip, Input, Spinner } from '@/lib/heroui-compat'
import { apiRequest, useAPI } from '@/lib/hooks/useSWR'
import toast from 'react-hot-toast'

type MarketFilter = 'reported' | 'all'

interface AdminMarketReport {
  id: number
  reason: 'infringement' | 'sexual' | 'violence' | 'spam' | 'other'
  detail: string | null
  createAt: string
  handled: boolean
}

interface AdminMarketSchemeSummary {
  version?: string
  author?: string
  schemaCount: number
  entryCount: number
  hasScripts: boolean
}

interface AdminMarketPicture {
  id: string
  url?: string
  previewUrl?: string
  bytes: number
  width: number
  height: number
}

interface AdminMarketItem {
  id: string
  kind: 'theme' | 'keyboard' | 'scheme'
  name: string
  description: string
  source?: string
  scheme?: AdminMarketSchemeSummary
  pictures?: AdminMarketPicture[]
  author: { id: string; name: string }
  formatVersion: number
  contentHash: string
  contentBytes: number
  fileUrl?: string
  downloadUrl?: string
  status: 'PUBLISHED' | 'HIDDEN'
  note: string | null
  createAt: string
  publishedAt: string
  openReportCount: number
  reports: AdminMarketReport[]
}

const KIND_LABELS: Record<AdminMarketItem['kind'], string> = {
  theme: '主题',
  scheme: '方案',
  keyboard: '键盘',
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}

function isHttpUrl(value: string): boolean {
  if (!/^https?:\/\//i.test(value) || /\s/.test(value)) return false
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname)
  } catch {
    return false
  }
}

const REASON_LABELS: Record<AdminMarketReport['reason'], string> = {
  infringement: '侵权',
  sexual: '色情',
  violence: '暴力',
  spam: '垃圾信息',
  other: '其他',
}

export default function AdminMarketPage() {
  const [filter, setFilter] = useState<MarketFilter>('reported')
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [busyId, setBusyId] = useState<string | null>(null)

  const { data, isLoading, mutate } = useAPI<{ items: AdminMarketItem[] }>(
    `/api/admin/market?filter=${filter}`,
    { keepPreviousData: false },
  )

  const runAction = async (
    item: AdminMarketItem,
    action: 'hide' | 'show' | 'dismiss_reports',
  ) => {
    const note = (notes[item.id] ?? item.note ?? '').trim()
    if (action === 'hide' && !note) {
      toast.error('请填写隐藏原因')
      return
    }

    setBusyId(item.id)
    try {
      await apiRequest(`/api/admin/market/${encodeURIComponent(item.id)}`, {
        method: 'POST',
        body: action === 'hide' ? { action, note } : { action },
      })
      toast.success(
        action === 'hide' ? '已隐藏' : action === 'show' ? '已恢复显示' : '已忽略举报',
      )
      await mutate()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '操作失败')
    } finally {
      setBusyId(null)
    }
  }

  const items = data?.items ?? []

  return (
    <div className="max-w-4xl mx-auto px-4 py-8 flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold">市场管理</h1>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant={filter === 'reported' ? 'solid' : 'flat'}
            color={filter === 'reported' ? 'primary' : 'default'}
            onPress={() => setFilter('reported')}
          >
            待处理举报
          </Button>
          <Button
            size="sm"
            variant={filter === 'all' ? 'solid' : 'flat'}
            color={filter === 'all' ? 'primary' : 'default'}
            onPress={() => setFilter('all')}
          >
            全部
          </Button>
        </div>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : items.length === 0 ? (
        <p className="text-sm text-default-400 text-center py-8">暂无记录</p>
      ) : (
        <div className="flex flex-col gap-4">
          {items.map((item) => {
            const busy = busyId === item.id
            return (
              <div
                key={item.id}
                className="rounded-2xl border border-default-200 bg-content1 p-5 flex flex-col gap-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-base">{item.name}</span>
                    <Chip size="sm" variant="flat" color="primary">
                      {KIND_LABELS[item.kind]}
                    </Chip>
                    {item.kind === 'scheme' && item.scheme?.hasScripts && (
                      <Chip size="sm" variant="flat" color="warning">
                        含 Lua 脚本
                      </Chip>
                    )}
                    <Chip
                      size="sm"
                      variant="flat"
                      color={item.status === 'PUBLISHED' ? 'success' : 'danger'}
                    >
                      {item.status === 'PUBLISHED' ? '已发布' : '已隐藏'}
                    </Chip>
                    <span className="text-xs text-default-500">
                      {formatBytes(item.contentBytes)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-default-500">
                    <span>
                      {item.author.name} · {item.author.id}
                    </span>
                    {(item.downloadUrl || item.fileUrl) && (
                      <a
                        href={item.downloadUrl || item.fileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        download
                        className="text-primary underline"
                      >
                        下载文件
                      </a>
                    )}
                  </div>
                </div>

                {item.description && (
                  <p className="text-sm text-default-700 break-words">{item.description}</p>
                )}

                {item.pictures && item.pictures.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    {item.pictures.some((pic) => pic.previewUrl) ? (
                      item.pictures.map((pic) =>
                        pic.previewUrl ? (
                          <a
                            key={pic.id}
                            href={pic.url || pic.previewUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block overflow-hidden rounded-lg border border-default-200 bg-default-100"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={pic.previewUrl}
                              alt={pic.id}
                              loading="lazy"
                              className="h-20 w-auto max-w-36 object-cover"
                            />
                          </a>
                        ) : null,
                      )
                    ) : (
                      <span className="text-xs text-default-400">
                        含 {item.pictures.length} 张图片（已隐藏）
                      </span>
                    )}
                  </div>
                )}

                {item.kind === 'scheme' && item.source && (
                  <p className="text-xs text-default-600 break-all">
                    来源：
                    {isHttpUrl(item.source) ? (
                      <a
                        href={item.source}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary underline"
                      >
                        {item.source}
                      </a>
                    ) : (
                      item.source
                    )}
                  </p>
                )}

                {item.note && (
                  <p className="text-xs text-danger break-words">隐藏原因：{item.note}</p>
                )}

                {item.openReportCount > 0 && (
                  <div className="rounded-xl border border-default-200 divide-y divide-default-100">
                    <div className="px-3 py-1.5 text-xs text-default-500">
                      未处理举报：{item.openReportCount} 条
                    </div>
                    {item.reports.map((report) => (
                      <div key={report.id} className="px-3 py-2 flex flex-col gap-1 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <Chip size="sm" variant="flat" color="warning">
                            {REASON_LABELS[report.reason]}
                          </Chip>
                          <span className="text-default-400">
                            {new Date(report.createAt).toLocaleString('zh-CN')}
                          </span>
                        </div>
                        {report.detail && (
                          <p className="text-default-600 break-words">{report.detail}</p>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap items-end gap-2 pt-1">
                  <Input
                    size="sm"
                    label="隐藏原因"
                    className="flex-1 min-w-48"
                    value={notes[item.id] ?? item.note ?? ''}
                    maxLength={500}
                    isDisabled={busy}
                    onValueChange={(value: string) =>
                      setNotes((prev) => ({ ...prev, [item.id]: value }))
                    }
                  />
                  <Button
                    size="sm"
                    color="danger"
                    variant="flat"
                    isLoading={busy}
                    isDisabled={busy}
                    onPress={() => void runAction(item, 'hide')}
                  >
                    隐藏
                  </Button>
                  <Button
                    size="sm"
                    color="success"
                    variant="flat"
                    isLoading={busy}
                    isDisabled={busy || item.status === 'PUBLISHED'}
                    onPress={() => void runAction(item, 'show')}
                  >
                    恢复显示
                  </Button>
                  <Button
                    size="sm"
                    variant="flat"
                    isLoading={busy}
                    isDisabled={busy || item.reports.length === 0}
                    onPress={() => void runAction(item, 'dismiss_reports')}
                  >
                    忽略举报
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
