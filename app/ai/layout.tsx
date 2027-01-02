import type { Metadata } from 'next'
import { SHARE_IMAGE } from '@/lib/shareImage'

export const metadata: Metadata = {
  title: 'KeyTao AI 智能服务与订阅',
  description:
    'KeyTao 输入法内置 AI 能力：PC 与移动端边输边译、AI 润色与翻译面板、云端智能联想与原地错字修复，支持多端账号自动同步。',
  openGraph: {
    title: 'KeyTao AI 智能服务与订阅',
    description:
      'PC 与移动端输入法内直接完成边输边译、4 种风格润色、8 国语言互译、云端联想与原地纠错。',
    images: [SHARE_IMAGE],
  },
}

export default function AiLayout({ children }: { children: React.ReactNode }) {
  return children
}
