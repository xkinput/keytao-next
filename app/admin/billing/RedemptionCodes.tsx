'use client'

import { useState, type FormEvent } from 'react'
import { Button, Chip, Spinner, Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/lib/heroui-compat'
import { apiRequest, useAPI } from '@/lib/hooks/useSWR'
import { dateText, formNumber, NumberField, PlanSelect, selectClass, userName } from './shared'

type Code = {
  id: number; codePreview: string; plan: { name: string } | null; durationDays: number
  bonusPredict: number; bonusTransform: number; note: string | null; isExpired: boolean
  usedAt: string | null; revokedAt: string | null; usedBy: Parameters<typeof userName>[0] | null
}

export default function RedemptionCodes() {
  const { data, error, isLoading, mutate } = useAPI<{ codes: Code[] }>('/api/admin/billing/codes')
  const [generated, setGenerated] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [failure, setFailure] = useState('')

  async function change(action: () => Promise<void>) {
    setBusy(true)
    setFailure('')
    try {
      await action()
      await mutate()
    } catch (error) {
      setFailure(error instanceof Error ? error.message : '操作失败')
    } finally {
      setBusy(false)
    }
  }

  function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    void change(async () => {
      const result = await apiRequest<{ codes: string[] }>('/api/admin/billing/codes', {
        method: 'POST',
        body: {
          planSlug: form.get('planSlug') || null, count: formNumber(form, 'count'), durationDays: formNumber(form, 'durationDays'),
          bonusPredict: formNumber(form, 'bonusPredict'), bonusTransform: formNumber(form, 'bonusTransform'), note: form.get('note'),
        },
      })
      setCopied(false)
      setGenerated(result.codes)
    })
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(generated.join('\n'))
      setCopied(true)
    } catch {
      setFailure('复制失败，请选中文本手动复制')
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={generate} className="grid items-end gap-3 rounded-lg border border-default-200 p-4 sm:grid-cols-3">
        <PlanSelect />
        <NumberField name="durationDays" label="天数（留空使用计划默认值）" max={36500} />
        <NumberField name="count" label="生成数量（1–50）" defaultValue="1" min={1} max={50} />
        <NumberField name="bonusPredict" label="附加联想额度" />
        <NumberField name="bonusTransform" label="附加润色额度" />
        <label className="grid gap-1 text-sm">备注<input className={selectClass} name="note" maxLength={500} /></label>
        <Button type="submit" color="primary" isDisabled={busy}>生成兑换码</Button>
      </form>
      {generated.length > 0 && (
        <section className="space-y-2 rounded-lg border border-default-200 p-4">
          <h2 className="font-semibold">本次生成的兑换码</h2>
          <p className="text-sm text-default-600">明文仅在生成时返回，请立即复制保存。</p>
          <textarea className="block w-full rounded-md border border-default-300 bg-background p-2 font-mono text-sm" aria-label="本次生成的兑换码" readOnly rows={Math.min(generated.length, 8)} value={generated.join('\n')} />
          <Button size="sm" variant="flat" onPress={copy}>{copied ? '已复制' : '一键复制全部'}</Button>
        </section>
      )}
      {(failure || error) && <p role="alert" className="text-danger">{failure || error.message}</p>}
      {isLoading ? <Spinner label="加载兑换码…" /> : (
        <Table aria-label="兑换码列表">
          <TableHeader>
            <TableColumn>兑换码</TableColumn>
            <TableColumn>内容</TableColumn>
            <TableColumn>状态</TableColumn>
            <TableColumn>使用人</TableColumn>
            <TableColumn>备注</TableColumn>
            <TableColumn pin="right">操作</TableColumn>
          </TableHeader>
          <TableBody emptyContent="暂无兑换码">
            {(data?.codes ?? []).map(code => {
              const status = code.usedAt
                ? { label: '已兑换', color: 'default' as const }
                : code.revokedAt
                  ? { label: '已作废', color: 'danger' as const }
                  : code.isExpired
                    ? { label: '已过期', color: 'warning' as const }
                    : { label: '未使用', color: 'success' as const }
              const planLine = code.plan
                ? `${code.plan.name}${code.durationDays ? ` · ${code.durationDays} 天` : ''}`
                : '仅附加额度'
              const bonusParts = [
                code.bonusPredict ? `+${code.bonusPredict.toLocaleString('zh-CN')} 联想` : null,
                code.bonusTransform ? `+${code.bonusTransform.toLocaleString('zh-CN')} 润色` : null,
              ].filter(Boolean).join(' · ')
              return (
                <TableRow key={code.id}>
                  <TableCell className="whitespace-nowrap font-mono text-xs">{code.codePreview}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <div className="font-medium text-foreground">{planLine}</div>
                    {bonusParts && <div className="mt-0.5 text-xs text-default-500 tabular-nums">{bonusParts}</div>}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Chip size="sm" variant="flat" color={status.color}>{status.label}</Chip>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {code.usedBy ? (
                      <div className="min-w-0 max-w-[180px]" title={`${userName(code.usedBy)} #${code.usedBy.id}`}>
                        <div className="truncate text-sm text-foreground">{userName(code.usedBy)}</div>
                        <div className="mt-0.5 text-xs text-default-500 tabular-nums">#{code.usedBy.id} · {dateText(code.usedAt)}</div>
                      </div>
                    ) : <span className="text-default-400">—</span>}
                  </TableCell>
                  <TableCell>
                    <div className="min-w-[100px] max-w-[200px] truncate text-xs text-default-600" title={code.note ?? undefined}>
                      {code.note || '—'}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {!code.usedAt && !code.revokedAt ? (
                      <Button size="sm" color="danger" variant="flat" isDisabled={busy} onPress={() => {
                        if (window.confirm(`作废兑换码 ${code.codePreview}？`)) {
                          void change(async () => { await apiRequest(`/api/admin/billing/codes/${code.id}`, { method: 'DELETE' }) })
                        }
                      }}>作废</Button>
                    ) : <span className="text-default-400">—</span>}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      )}
    </div>
  )
}
