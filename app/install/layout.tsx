import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: '下载与安装 KeyTao 输入法',
  description:
    '下载 KeyTao 4.0 跨平台输入法（macOS、Windows、Linux、Android、iOS），支持 Rime 与 ime-jd 双引擎、双端实时主题编辑与可选 AI 辅助，并提供 KeyTao Rime 方案包。',
  openGraph: {
    title: '下载与安装 KeyTao 输入法',
    description:
      '一套 KeyTao 客户端覆盖桌面与移动五个系统，内置 Rime 与 ime-jd 双引擎、主题与按键布局编辑，以及 KeyTao Rime 方案包下载。',
  },
}

export default function InstallLayout({ children }: { children: React.ReactNode }) {
  return children
}
