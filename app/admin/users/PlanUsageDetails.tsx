'use client'

import { useState, type FormEvent } from 'react'
import { Button, Chip, Input, Spinner, Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/lib/heroui-compat'
import { apiRequest, useAPI } from '@/lib/hooks/useSWR'
import { formatExpiryInWords, type AiQuotaRemainingView } from '@/lib/services/aiQuota'
import {
  dateText, formNumber, NumberField, OrdersTable, PlanChip, PlanSelect, QuotaCell,
  type Order, type Subscription,
} from '../billing/shared'

type Daily = {
  dateKey: string; predictCount: number; transformCount: number
  bonusPredictCount?: number; bonusTransformCount?: number
  predictPromptTokens: number; predictCompletionTokens: number; transformPromptTokens: number; transformCompletionTokens: number
}

type UsageSummary = {
  totalPredict: number
  totalTransform: number
  totalTokens: number
  wordCommits: number
  spaceWordCommits: number
  tabWordCommits: number
  aiShownCount: number
  aiAcceptedCount: number
  adoptionRate: number | null
}

const pct = (rate: number | null | undefined) =>
  rate === null || rate === undefined ? '—' : `${(rate * 100).toFixed(1)}%`

const QUICK_PLANS = [
  { slug: 'trial', label: '补发 3 天试用', durationDays: 3 },
  { slug: 'lite_monthly', label: '轻享 Lite · 30天' },
  { slug: 'lite_yearly', label: '轻享 Lite · 365天' },
  { slug: 'pro_monthly', label: '专业 Pro · 30天' },
  { slug: 'pro_yearly', label: '专业 Pro · 365天' },
  { slug: 'max_monthly', label: '旗舰 Max · 30天' },
  { slug: 'max_yearly', label: '旗舰 Max · 365天' },
] as const

const QUICK_QUOTA_PACKS = [
  { predict: 300, transform: 20, label: '+300 联想 / +20 润色' },
  { predict: 1000, transform: 80, label: '+1,000 联想 / +80 润色' },
  { predict: 3000, transform: 200, label: '+3,000 联想 / +200 润色' },
  { predict: 10000, transform: 500, label: '+10,000 联想 / +500 润色' },
] as const

export default function PlanUsageDetails({
  userId,
  onChange,
  compact = false,
}: {
  userId: number
  onChange: () => Promise<unknown>
  compact?: boolean
}) {
  const url = `/api/admin/users/${userId}`
  const { data, error, mutate } = useAPI<{
    daily: Daily[]
    subscription: Subscription
    quota: AiQuotaRemainingView
    usage: UsageSummary
    orders: Order[]
  }>(`${url}/usage`, { keepPreviousData: false })
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [message, setMessage] = useState('')
  const [note, setNote] = useState('')

  async function update(body: Record<string, unknown>, label = '订阅与额度已更新', form?: HTMLFormElement) {
    setBusy(true)
    setFailure('')
    setMessage('')
    const trimmedNote = note.trim()
    try {
      await apiRequest<{ subscription: Subscription }>(`${url}/subscription`, {
        method: 'PUT',
        body: trimmedNote ? { ...body, note: trimmedNote } : body,
      })
      form?.reset()
      setNote('')
      setMessage(label)
      await Promise.all([mutate(), onChange()])
    } catch (error) {
      setFailure(error instanceof Error ? error.message : '更新失败')
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>, build: (form: FormData) => Record<string, unknown>, label: string) {
    event.preventDefault()
    void update(build(new FormData(event.currentTarget)), label, event.currentTarget)
  }

  if (error && !data) return <p role="alert">{error.message}</p>
  if (!data) return <Spinner label="加载计划与用量…" />
  const { subscription, quota, usage } = data
  const expiry = formatExpiryInWords(subscription.expiresAt, subscription.status)

  return (
    <div className="space-y-5">
      {/* Current status + remaining quota meters */}
      <div className="space-y-4 rounded-xl border border-default-200 bg-background/60 p-4">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <PlanChip subscription={subscription} />
          {expiry && <span className="text-default-600 tabular-nums">{expiry}</span>}
          <Chip size="sm" variant="flat" color={subscription.hasUsedTrial ? 'warning' : 'default'}>
            {subscription.hasUsedTrial
              ? `已试用过（${dateText(subscription.trialClaimedAt ?? null)}）`
              : '尚未领取试用'}
          </Chip>
        </div>

        <div className="grid grid-cols-1 gap-4 border-t border-default-200/70 pt-3 sm:grid-cols-3">
          <div>
            <div className="mb-2 text-xs font-medium text-default-500">今天还剩</div>
            <QuotaCell pair={quota.today} />
          </div>
          <div>
            <div className="mb-2 text-xs font-medium text-default-500">{quota.period.isTrial ? '试用还剩' : '本月还剩'}</div>
            <QuotaCell pair={quota.period} />
          </div>
          <div>
            <div className="mb-2 text-xs font-medium text-default-500">额度包还剩</div>
            <QuotaCell pair={quota.pack} />
          </div>
        </div>

        <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-default-200/70 pt-3 text-xs text-default-500 tabular-nums">
          <div>
            AI 采用率{' '}
            <strong className="font-semibold text-foreground">{pct(usage.adoptionRate)}</strong>
            <span className="ml-1">({usage.aiAcceptedCount.toLocaleString('zh-CN')} / {usage.aiShownCount.toLocaleString('zh-CN')})</span>
          </div>
          <div>
            累计 Token{' '}
            <strong className="font-semibold text-foreground">{usage.totalTokens.toLocaleString('zh-CN')}</strong>
          </div>
          <div>
            累计调用{' '}
            <strong className="font-semibold text-foreground">
              {usage.totalPredict.toLocaleString('zh-CN')} / {usage.totalTransform.toLocaleString('zh-CN')}
            </strong>
          </div>
          <div>
            输入词数{' '}
            <strong className="font-semibold text-foreground">{usage.wordCommits.toLocaleString('zh-CN')}</strong>
            <span className="ml-1">(空 {usage.spaceWordCommits.toLocaleString('zh-CN')} · Tab {usage.tabWordCommits.toLocaleString('zh-CN')})</span>
          </div>
        </div>
      </div>

      <Input
        label="操作备注（选填，将写入后台发放流水）"
        placeholder="例如：内部测试补发 3 天试用 / 微信收款核验通过"
        value={note}
        onValueChange={setNote}
        maxLength={300}
      />

      {/* 1-Click Quick Allocation */}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-2.5 rounded-xl border border-default-200 p-4">
          <div className="text-sm font-semibold text-foreground">一键开通套餐 / 补发试用</div>
          <div className="flex flex-wrap gap-2">
            {QUICK_PLANS.map(item => (
              <Button
                key={item.slug}
                size="sm"
                variant="flat"
                color={item.slug === 'trial' ? 'warning' : item.slug.startsWith('pro') ? 'primary' : 'default'}
                isDisabled={busy}
                onPress={() => void update(
                  'durationDays' in item
                    ? { planSlug: item.slug, durationDays: item.durationDays }
                    : { planSlug: item.slug },
                  `已${item.label}`,
                )}
              >
                {item.label}
              </Button>
            ))}
          </div>
        </div>

        <div className="space-y-2.5 rounded-xl border border-default-200 p-4">
          <div className="text-sm font-semibold text-foreground">一键追加额度包</div>
          <div className="flex flex-wrap gap-2">
            {QUICK_QUOTA_PACKS.map(pack => (
              <Button
                key={pack.label}
                size="sm"
                variant="flat"
                color="secondary"
                isDisabled={busy}
                onPress={() => void update(
                  { addBonusPredict: pack.predict, addBonusTransform: pack.transform },
                  `已追加 ${pack.label}`,
                )}
              >
                {pack.label}
              </Button>
            ))}
          </div>
        </div>
      </div>

      {/* Custom Fine-grained Allocation */}
      <div className="grid gap-3 sm:grid-cols-3">
        <form
          className="space-y-2 rounded-xl border border-default-200 p-3"
          onSubmit={event => submit(event, form => ({
            planSlug: form.get('planSlug'), durationDays: formNumber(form, 'durationDays'),
          }), '已更新订阅计划')}
        >
          <PlanSelect allowFreeTrial />
          <NumberField name="durationDays" min={1} max={36500} label="自定义天数（留空用默认值）" />
          <Button type="submit" color="primary" size="sm" isDisabled={busy}>授予或更换</Button>
        </form>

        <form
          className="space-y-2 rounded-xl border border-default-200 p-3"
          onSubmit={event => submit(event, form => ({
            extendDays: formNumber(form, 'extendDays'),
          }), '已延长到期时间')}
        >
          <NumberField name="extendDays" min={1} max={36500} label="续期天数" defaultValue="30" />
          <Button type="submit" variant="flat" size="sm" isDisabled={busy || subscription.tier === 'free'}>延长到期时间</Button>
        </form>

        <form
          className="space-y-2 rounded-xl border border-default-200 p-3"
          onSubmit={event => submit(event, form => ({
            addBonusPredict: formNumber(form, 'predict'), addBonusTransform: formNumber(form, 'transform'),
          }), '已追加自定义额度包')}
        >
          <NumberField name="predict" label="自定义增加联想次数" />
          <NumberField name="transform" label="自定义增加润色次数" />
          <Button type="submit" variant="flat" size="sm" isDisabled={busy}>追加额度</Button>
        </form>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          color="danger"
          variant="flat"
          isDisabled={busy || subscription.status === 'REVOKED'}
          onPress={() => {
            if (window.confirm('撤销订阅并清空附加额度？')) void update({ revoke: true }, '已撤销该用户订阅与附加额度')
          }}
        >
          撤销订阅与额度
        </Button>
        {failure && <p role="alert" className="text-sm text-danger">{failure}</p>}
        {message && <p role="status" className="text-sm text-success">{message}</p>}
      </div>

      {!compact && (
        <>
          <section className="space-y-2">
            <h2 className="font-semibold">近 30 天用量</h2>
            <Table aria-label="近 30 天用量" pinLast={false}>
              <TableHeader>
                <TableColumn>日期</TableColumn>
                <TableColumn className="text-right">联想次数</TableColumn>
                <TableColumn className="text-right">润色次数</TableColumn>
                <TableColumn className="text-right">联想 Token</TableColumn>
                <TableColumn className="text-right">润色 Token</TableColumn>
              </TableHeader>
              <TableBody emptyContent="近 30 天无用量">
                {data.daily.map(day => (
                  <TableRow key={day.dateKey}>
                    <TableCell className="whitespace-nowrap font-mono text-xs">{day.dateKey}</TableCell>
                    <TableCell className="whitespace-nowrap text-right tabular-nums">
                      {(day.predictCount + (day.bonusPredictCount ?? 0)).toLocaleString('zh-CN')}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right tabular-nums">
                      {(day.transformCount + (day.bonusTransformCount ?? 0)).toLocaleString('zh-CN')}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right tabular-nums">
                      {(day.predictPromptTokens + day.predictCompletionTokens).toLocaleString('zh-CN')}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right tabular-nums">
                      {(day.transformPromptTokens + day.transformCompletionTokens).toLocaleString('zh-CN')}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>
          <section className="space-y-2">
            <h2 className="font-semibold">订单历史</h2>
            <OrdersTable orders={data.orders} />
          </section>
        </>
      )}
    </div>
  )
}
