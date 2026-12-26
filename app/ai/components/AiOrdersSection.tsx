'use client'

import { Button, Chip, Spinner } from '@/lib/heroui-compat'
import { IconReceipt, IconRefresh } from '@tabler/icons-react'
import {
  CHANNEL_LABELS,
  formatDate,
  formatPrice,
  ORDER_STATUS_META,
  XORPAY_STATUS_META,
  type UserOrder,
} from '../types'

interface AiOrdersSectionProps {
  orders: UserOrder[] | undefined
  ordersLoading: boolean
  copiedOrder: string | null
  onRefreshOrders: () => void
  onSelectOrder: (order: UserOrder) => void
  onCopyText: (text: string) => void
}

export function AiOrdersSection({
  orders,
  ordersLoading,
  copiedOrder,
  onRefreshOrders,
  onSelectOrder,
  onCopyText,
}: AiOrdersSectionProps) {
  return (
    <section
      id="orders"
      aria-labelledby="ai-orders-heading"
      className="surface-panel space-y-3 rounded-2xl p-5 sm:p-6"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <IconReceipt className="h-5 w-5 text-primary" aria-hidden="true" />
          <h2 id="ai-orders-heading" className="text-base font-semibold text-foreground">
            我的订单记录
          </h2>
        </div>
        <Button
          size="sm"
          variant="light"
          startContent={<IconRefresh className="h-4 w-4" />}
          onPress={onRefreshOrders}
        >
          刷新
        </Button>
      </div>

      {ordersLoading ? (
        <div className="py-6 text-center">
          <Spinner size="sm" label="加载订单…" />
        </div>
      ) : !orders?.length ? (
        <p className="py-4 text-center text-sm text-default-400">暂无订单记录</p>
      ) : (
        <div className="divide-y divide-default-100 rounded-xl border border-default-200/80">
          {orders.map(order => {
            const st = ORDER_STATUS_META[order.status] ?? { label: order.status, color: 'default' as const }
            const xp = order.xorpayStatus ? XORPAY_STATUS_META[order.xorpayStatus] : null
            const isSponsor = order.purpose === 'SPONSOR'
            const isAdminGrant = order.purpose === 'ADMIN_GRANT' || order.channel === 'ADMIN_GRANT'
            const isTrial = order.purpose === 'TRIAL' || order.channel === 'TRIAL'
            const displayStatus = isTrial && order.status === 'PAID'
              ? { label: '已领取', color: 'success' as const }
              : st
            return (
              <div
                key={order.orderNo}
                className="flex flex-col justify-between gap-2 p-4 sm:flex-row sm:items-center"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Chip
                      size="sm"
                      variant="flat"
                      color={isSponsor ? 'secondary' : isAdminGrant ? 'warning' : isTrial ? 'success' : 'primary'}
                      className="h-5 text-[11px]"
                    >
                      {isSponsor ? '项目赞助' : isAdminGrant ? '后台发放' : isTrial ? '免费体验' : 'AI 订阅'}
                    </Chip>
                    <span className="text-sm font-semibold text-foreground">
                      {isSponsor
                        ? '赞助键道项目'
                        : isAdminGrant
                          ? (order.plan?.name ? `后台发放 · ${order.plan.name}` : '后台额度 / 订阅调整')
                          : isTrial
                            ? 'KeyTao AI 免费体验'
                            : (order.plan?.name ? `KeyTao AI ${order.plan.name}` : 'AI 订阅')}
                    </span>
                    <span className="font-mono text-sm font-semibold text-primary">
                      ¥{formatPrice(order.amountFen)}
                    </span>
                    <Chip size="sm" variant="flat" color={displayStatus.color} className="h-5 text-[11px]">
                      {displayStatus.label}
                    </Chip>
                    {xp && (
                      <Chip size="sm" variant="flat" color={xp.color} className="h-5 text-[11px]">
                        {xp.label}
                      </Chip>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-default-500">
                    <span className="font-mono">订单号：{order.orderNo}</span>
                    <span>{CHANNEL_LABELS[order.channel] ?? order.channel}</span>
                    <span>{isTrial ? '领取：' : '下单：'}{formatDate(order.createdAt)}</span>
                    {order.paidAt && <span className="text-success">{isTrial ? '生效：' : '到账：'}{formatDate(order.paidAt)}</span>}
                  </div>
                  {order.sponsorMessage && (
                    <p className="text-xs text-default-400">留言：{order.sponsorMessage}</p>
                  )}
                  {(isAdminGrant || isTrial) && order.payerNote && (
                    <p className="text-xs text-default-400">{order.payerNote}</p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {order.status === 'PENDING' && (
                    order.channel === 'XORPAY_WECHAT'
                    || order.channel === 'XORPAY_ALIPAY'
                    || order.channel === 'MANUAL_QR'
                  ) && (
                    <Button
                      size="sm"
                      variant="flat"
                      color="primary"
                      onPress={() => onSelectOrder(order)}
                    >
                      {order.channel === 'MANUAL_QR' ? '查看收款码 / 填备注' : '查单 / 继续支付'}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="light"
                    onPress={() => onCopyText(order.orderNo)}
                  >
                    {copiedOrder === order.orderNo ? '已复制' : '复制单号'}
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
