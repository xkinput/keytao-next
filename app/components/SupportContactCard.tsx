'use client'

import { useState } from 'react'
import { Button, Chip } from '@/lib/heroui-compat'
import { IconBrandQq, IconBrandWechat, IconCheck, IconCopy, IconHelpCircle } from '@tabler/icons-react'
import { QrCodeBox } from './QrCodeBox'

const SUPPORT_QQ = '739497722'
const SUPPORT_WECHAT = 'reasink'

function ContactQr({
  imageSrc,
  fallbackValue,
  alt,
}: {
  imageSrc: string
  fallbackValue: string
  alt: string
}) {
  const [imgFailed, setImgFailed] = useState(false)
  if (!imgFailed) {
    return (
      <div className="inline-flex h-40 w-40 items-center justify-center overflow-hidden rounded-xl border border-default-200 bg-white p-2 shadow-sm">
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
  return <QrCodeBox value={fallbackValue} size={160} alt={alt} />
}

export function SupportContactCard({ orderNo }: { orderNo?: string | null }) {
  const [copied, setCopied] = useState<string | null>(null)
  const qqQrSrc = process.env.NEXT_PUBLIC_SUPPORT_QQ_QR_URL || '/contact-qq.jpg'
  const wechatQrSrc = process.env.NEXT_PUBLIC_SUPPORT_WECHAT_QR_URL || '/contact-wechat.jpg'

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
      className="w-full rounded-2xl border border-default-200 bg-content1 p-5 sm:p-6"
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <IconHelpCircle aria-hidden="true" className="h-5 w-5 text-primary" />
          <h2 className="text-base font-semibold text-foreground">遇到问题 · 联系客服</h2>
        </div>
        <p className="text-xs leading-relaxed text-default-500 sm:text-sm">
          如果付款后未自动到账、需要核对订单或有任何疑问，请添加开发者个人 QQ 或微信，发送您的
          <span className="font-medium text-foreground"> 登录用户名与订单号</span>
          ，我们会第一时间为您核实处理。
        </p>
        {orderNo && (
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-default-600">
            <span>当前订单号：</span>
            <code className="rounded bg-default-100 px-2 py-0.5 font-mono text-foreground">{orderNo}</code>
            <Button
              size="sm"
              variant="flat"
              startContent={copied === 'order' ? <IconCheck className="h-3.5 w-3.5" /> : <IconCopy className="h-3.5 w-3.5" />}
              onPress={() => copy('order', orderNo)}
            >
              {copied === 'order' ? '已复制' : '复制订单号'}
            </Button>
          </div>
        )}
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="flex flex-col items-center gap-3 rounded-xl border border-default-200/80 bg-background/60 p-4">
          <Chip color="primary" variant="flat" size="sm" startContent={<IconBrandQq className="h-3.5 w-3.5" />}>
            客服 QQ
          </Chip>
          <ContactQr
            imageSrc={qqQrSrc}
            fallbackValue={`https://qm.qq.com/q/keytao?qq=${SUPPORT_QQ}`}
            alt="客服 QQ 二维码"
          />
          <div className="flex items-center gap-2">
            <span className="font-mono text-sm font-semibold text-foreground">{SUPPORT_QQ}</span>
            <Button
              size="sm"
              variant="flat"
              startContent={copied === 'qq' ? <IconCheck className="h-3.5 w-3.5" /> : <IconCopy className="h-3.5 w-3.5" />}
              onPress={() => copy('qq', SUPPORT_QQ)}
            >
              {copied === 'qq' ? '已复制' : '复制 QQ'}
            </Button>
          </div>
        </div>

        <div className="flex flex-col items-center gap-3 rounded-xl border border-default-200/80 bg-background/60 p-4">
          <Chip color="success" variant="flat" size="sm" startContent={<IconBrandWechat className="h-3.5 w-3.5" />}>
            客服微信
          </Chip>
          <ContactQr
            imageSrc={wechatQrSrc}
            fallbackValue={`weixin://dl/chat?${SUPPORT_WECHAT}`}
            alt="客服微信二维码"
          />
          <div className="flex items-center gap-2">
            <span className="font-mono text-sm font-semibold text-foreground">{SUPPORT_WECHAT}</span>
            <Button
              size="sm"
              variant="flat"
              startContent={copied === 'wechat' ? <IconCheck className="h-3.5 w-3.5" /> : <IconCopy className="h-3.5 w-3.5" />}
              onPress={() => copy('wechat', SUPPORT_WECHAT)}
            >
              {copied === 'wechat' ? '已复制' : '复制微信号'}
            </Button>
          </div>
        </div>
      </div>
    </section>
  )
}
