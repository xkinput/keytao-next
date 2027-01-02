import type { Metadata } from 'next'
import { SHARE_IMAGE } from '@/lib/shareImage'

export const metadata: Metadata = {
  title: '下载与安装 KeyTao 输入法',
  description:
    '下载开源输入法 KeyTao，支持 macOS、Windows、Linux、Android 和 iOS。内置全拼、双拼和键道等输入方案，可边改边看调主题与键盘布局，并附带 KeyTao Rime 方案包。',
  openGraph: {
    title: '下载与安装 KeyTao 输入法',
    description:
      '支持五个系统的开源输入法 KeyTao，内置多种拼音与音形方案、13 套可改的主题与按键特效，同时提供 KeyTao Rime 方案包下载。',
    images: [SHARE_IMAGE],
  },
}

export default function InstallLayout({ children }: { children: React.ReactNode }) {
  return children
}
