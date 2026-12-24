import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: '下载与安装 KeyTao 输入法',
  description:
    '下载 KeyTao 原生全平台输入法（macOS / Windows / Linux / Android / iOS），浏览界面截图与特性，并获取最新版 KeyTao Rime 方案包。',
  openGraph: {
    title: '下载与安装 KeyTao 输入法',
    description:
      '全平台开源输入法 KeyTao 客户端下载、真实桌面与移动端界面展示，以及 KeyTao Rime 通用方案包直链下载。',
  },
}

export default function InstallLayout({ children }: { children: React.ReactNode }) {
  return children
}
