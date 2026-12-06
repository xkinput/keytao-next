'use client'

import { useState, type FormEvent } from 'react'
import { Button, Spinner, Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/lib/heroui-compat'
import { apiRequest, useAPI } from '@/lib/hooks/useSWR'
import { dateText, formNumber, NumberField, OrdersTable, PlanChip, PlanSelect, type Order, type Subscription } from '../billing/shared'

type Daily = {
  dateKey: string; predictCount: number; transformCount: number
  predictPromptTokens: number; predictCompletionTokens: number; transformPromptTokens: number; transformCompletionTokens: number
}

export default function PlanUsageDetails({ userId, onChange }: { userId: number; onChange: () => Promise<unknown> }) {
  const url = `/api/admin/users/${userId}`
  const { data, error, mutate } = useAPI<{ daily: Daily[]; subscription: Subscription; orders: Order[] }>(`${url}/usage`, { keepPreviousData: false })
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [message, setMessage] = useState('')

  async function update(body: Record<string, unknown>, form?: HTMLFormElement) {
    setBusy(true)
    setFailure('')
    setMessage('')
    try {
      const result = await apiRequest<{ subscription: Subscription }>(`${url}/subscription`, { method: 'PUT', body })
      form?.reset()
      setMessage('订阅已更新')
      await Promise.all([mutate(current => current && { ...current, subscription: result.subscription }, { revalidate: false }), onChange()])
    } catch (error) {
      setFailure(error instanceof Error ? error.message : '更新失败')
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>, build: (form: FormData) => Record<string, unknown>) {
    event.preventDefault()
    void update(build(new FormData(event.currentTarget)), event.currentTarget)
  }

  if (error && !data) return <p role="alert">{error.message}</p>
  if (!data) return <Spinner label="加载计划与用量…" />
  const { subscription } = data
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <PlanChip subscription={subscription} /> <span>到期时间 {dateText(subscription.expiresAt)}</span>
        <span>附加额度（联想 / 润色）{subscription.bonusPredictBalance} / {subscription.bonusTransformBalance}</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <form className="space-y-2 rounded-lg border border-default-200 p-3" onSubmit={event => submit(event, form => ({
          planSlug: form.get('planSlug'), durationDays: formNumber(form, 'durationDays'),
        }))}>
          <PlanSelect allowFreeTrial />
          <NumberField name="durationDays" min={1} max={36500} label="天数（留空使用计划默认值）" />
          <Button type="submit" color="primary" size="sm" isDisabled={busy}>授予或更换</Button>
        </form>
        <form className="space-y-2 rounded-lg border border-default-200 p-3" onSubmit={event => submit(event, form => ({
          extendDays: formNumber(form, 'extendDays'),
        }))}>
          <NumberField name="extendDays" min={1} max={36500} label="续期天数" defaultValue="30" />
          <Button type="submit" variant="flat" size="sm" isDisabled={busy || subscription.tier === 'free'}>延长到期时间</Button>
        </form>
        <form className="space-y-2 rounded-lg border border-default-200 p-3" onSubmit={event => submit(event, form => ({
          addBonusPredict: formNumber(form, 'predict'), addBonusTransform: formNumber(form, 'transform'),
        }))}>
          <NumberField name="predict" label="增加联想额度" />
          <NumberField name="transform" label="增加润色额度" />
          <Button type="submit" variant="flat" size="sm" isDisabled={busy}>追加额度</Button>
        </form>
      </div>
      <Button size="sm" color="danger" variant="flat" isDisabled={busy || subscription.status === 'REVOKED'} onPress={() => {
        if (window.confirm('撤销订阅并清空附加额度？')) void update({ revoke: true })
      }}>撤销订阅</Button>
      {failure && <p role="alert" className="text-danger">{failure}</p>}
      {message && <p role="status" className="text-success">{message}</p>}
      <section className="space-y-2">
        <h2 className="font-semibold">近 30 天用量</h2>
        <div className="overflow-x-auto">
          <Table aria-label="近 30 天用量">
            <TableHeader>
              <TableColumn>日期</TableColumn><TableColumn>联想次数</TableColumn><TableColumn>润色次数</TableColumn>
              <TableColumn>联想 Token</TableColumn><TableColumn>润色 Token</TableColumn>
            </TableHeader>
            <TableBody emptyContent="近 30 天无用量">
              {data.daily.map(day => (
                <TableRow key={day.dateKey}>
                  <TableCell>{day.dateKey}</TableCell><TableCell>{day.predictCount}</TableCell><TableCell>{day.transformCount}</TableCell>
                  <TableCell>{day.predictPromptTokens + day.predictCompletionTokens}</TableCell>
                  <TableCell>{day.transformPromptTokens + day.transformCompletionTokens}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>
      <section className="space-y-2">
        <h2 className="font-semibold">订单历史</h2>
        <OrdersTable orders={data.orders} />
      </section>
    </div>
  )
}
