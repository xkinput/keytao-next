'use client'

import { useState, type FormEvent } from 'react'
import { Button, Spinner, Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/lib/heroui-compat'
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
        <div className="overflow-x-auto">
          <Table aria-label="兑换码列表">
            <TableHeader>
              <TableColumn>兑换码</TableColumn><TableColumn>计划</TableColumn><TableColumn>天数</TableColumn>
              <TableColumn>附加额度（联想 / 润色）</TableColumn><TableColumn>备注</TableColumn><TableColumn>状态</TableColumn>
              <TableColumn>使用人</TableColumn><TableColumn>操作</TableColumn>
            </TableHeader>
            <TableBody emptyContent="暂无兑换码">
              {(data?.codes ?? []).map(code => {
                const status = code.usedAt ? '已兑换' : code.revokedAt ? '已作废'
                  : code.isExpired ? '已过期' : '未使用'
                return (
                  <TableRow key={code.id}>
                    <TableCell className="font-mono">{code.codePreview}</TableCell><TableCell>{code.plan?.name ?? '仅附加额度'}</TableCell>
                    <TableCell>{code.durationDays || '—'}</TableCell><TableCell>{code.bonusPredict} / {code.bonusTransform}</TableCell>
                    <TableCell className="max-w-48 break-all">{code.note || '—'}</TableCell><TableCell>{status}</TableCell>
                    <TableCell>{code.usedBy ? `${userName(code.usedBy)} · #${code.usedBy.id} · ${dateText(code.usedAt)}` : '—'}</TableCell>
                    <TableCell>{!code.usedAt && !code.revokedAt && (
                      <Button size="sm" color="danger" variant="flat" isDisabled={busy} onPress={() => {
                        if (window.confirm(`作废兑换码 ${code.codePreview}？`)) {
                          void change(async () => { await apiRequest(`/api/admin/billing/codes/${code.id}`, { method: 'DELETE' }) })
                        }
                      }}>作废</Button>
                    )}</TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  )
}
