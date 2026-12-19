'use client'

import { useState } from 'react'
import { Button, Chip } from '@/lib/heroui-compat'
import { IconBrandQq, IconBrandWechat, IconCheck, IconCopy, IconHelpCircle } from '@tabler/icons-react'
import { QrCodeBox } from './QrCodeBox'

const SUPPORT_WECHAT = 'reasink'
const SUPPORT_QQ = '739497722'

function ContactQr({
  imageSrc,
  fallbackValue,
  alt,
  size = 128,
}: {
  imageSrc: string
  fallbackValue: string
  alt: string
  size?: number
}) {
  const [imgFailed, setImgFailed] = useState(false)
  if (!imgFailed) {
    return (
      <div
        style={{ width: size, height: size }}
        className="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-xl border border-default-200 bg-white p-1.5 shadow-sm"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={imageSrc}
          alt={alt}
          className="h-full w-full object-contain"
          onError={() => setImgFailed(true)}
        />
      </div>
    )
  }
  return <QrCodeBox value={fallbackValue} size={size} alt={alt} />
}

export function SupportContactCard({
  orderNo,
  accountHint,
}: {
  orderNo?: string | null
  accountHint?: string | null
}) {
  const [channel, setChannel] = useState<'wechat' | 'qq'>('wechat')
  const [copied, setCopied] = useState<string | null>(null)
  const wechatQrSrc = process.env.NEXT_PUBLIC_SUPPORT_WECHAT_QR_URL || '/contact-wechat.jpg'
  const qqQrSrc = process.env.NEXT_PUBLIC_SUPPORT_QQ_QR_URL || '/contact-qq.jpg'

  const isWechat = channel === 'wechat'
  const accountValue = isWechat ? SUPPORT_WECHAT : SUPPORT_QQ

  async function copy(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(label)
      setTimeout(() => setCopied(current => (current === label ? null : current)), 2000)
    } catch {
      // Ignore clipboard permission errors
    }
  }

  return (
    <section
      id="support"
      className="w-full rounded-2xl border border-default-200 bg-content1 p-4 sm:p-5"
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex-1 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <IconHelpCircle aria-hidden="true" className="h-5 w-5 text-primary" />
              <h2 className="text-base font-semibold text-foreground">遇到问题 · 联系客服</h2>
            </div>
            <div className="inline-flex rounded-lg border border-default-200 bg-background p-0.5">
              <button
                type="button"
                onClick={() => setChannel('wechat')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  isWechat ? 'bg-success text-white' : 'text-default-600 hover:text-foreground'
                }`}
              >
                <IconBrandWechat className="h-3.5 w-3.5" />
                微信
              </button>
              <button
                type="button"
                onClick={() => setChannel('qq')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  !isWechat ? 'bg-primary text-primary-foreground' : 'text-default-600 hover:text-foreground'
                }`}
              >
                <IconBrandQq className="h-3.5 w-3.5" />
                QQ
              </button>
            </div>
          </div>

          <p className="text-sm font-medium leading-relaxed text-foreground">
            付款后请添加{isWechat ? '微信' : ' QQ '}联系客服，并发送：
            <span className="text-primary">付款订单截图 + 您的个人登录账号</span>
            （核对后立即为您开通或处理）。
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <Chip
              size="sm"
              variant="flat"
              color={isWechat ? 'success' : 'primary'}
              startContent={isWechat ? <IconBrandWechat className="h-3.5 w-3.5" /> : <IconBrandQq className="h-3.5 w-3.5" />}
            >
              {isWechat ? '微信号' : 'QQ 号'}：{accountValue}
            </Chip>
            <Button
              size="sm"
              variant="flat"
              startContent={copied === 'contact' ? <IconCheck className="h-3.5 w-3.5" /> : <IconCopy className="h-3.5 w-3.5" />}
              onPress={() => copy('contact', accountValue)}
            >
              {copied === 'contact' ? '已复制' : isWechat ? '复制微信号' : '复制 QQ 号'}
            </Button>
            {orderNo && (
              <Button
                size="sm"
                variant="bordered"
                startContent={copied === 'order' ? <IconCheck className="h-3.5 w-3.5" /> : <IconCopy className="h-3.5 w-3.5" />}
                onPress={() => copy('order', accountHint ? `${accountHint} · ${orderNo}` : orderNo)}
              >
                {copied === 'order' ? '已复制单号' : `复制单号 ${orderNo}`}
              </Button>
            )}
          </div>
          <p className="text-xs text-default-400">
            点击右上角可切换微信（{SUPPORT_WECHAT}）或 QQ（{SUPPORT_QQ}）二维码。
          </p>
        </div>

        <div className="flex shrink-0 flex-col items-center gap-1.5 self-center">
          <ContactQr
            key={channel}
            imageSrc={isWechat ? wechatQrSrc : qqQrSrc}
            fallbackValue={isWechat ? `weixin://dl/chat?${SUPPORT_WECHAT}` : `https://qm.qq.com/q/keytao?qq=${SUPPORT_QQ}`}
            alt={isWechat ? '客服微信二维码' : '客服 QQ 二维码'}
            size={128}
          />
          <span className="text-[11px] text-default-500">
            {isWechat ? `微信：${SUPPORT_WECHAT}` : `QQ：${SUPPORT_QQ}`}
          </span>
        </div>
      </div>
    </section>
  )
}
