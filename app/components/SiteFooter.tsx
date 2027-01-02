import Link from 'next/link'

export default function SiteFooter() {
  return (
    <footer className="border-t border-default-200/70 bg-content1/55 py-6 text-xs text-default-500 backdrop-blur-md">
      <div className="app-container flex flex-col items-center justify-center gap-3 px-4 text-center sm:px-24">
        <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1.5">
          <span className="font-semibold tracking-tight text-foreground">
            KeyTao 星空键道
          </span>
          <span aria-hidden="true" className="hidden h-3 w-px bg-default-200 sm:inline-block" />
          <nav aria-label="页脚导航" className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
            <Link href="/install" className="transition-colors hover:text-foreground">
              下载安装
            </Link>
            <Link href="/market" className="transition-colors hover:text-foreground">
              市场
            </Link>
            <Link href="/ai" className="transition-colors hover:text-foreground">
              KeyTao AI
            </Link>
            <a
              href="https://keytao-docs.rea.ink/"
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-foreground"
            >
              使用文档
            </a>
            <Link href="/about" className="transition-colors hover:text-foreground">
              关于本站
            </Link>
            <Link href="/privacy" className="transition-colors hover:text-foreground">
              隐私说明
            </Link>
            <a
              href="https://github.com/xkinput/KeyTao"
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-foreground"
            >
              GitHub
            </a>
          </nav>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] text-default-400">
          <span>开源免费 · 社区共建</span>
          <span aria-hidden="true" className="h-2.5 w-px bg-default-200" />
          <a
            href="https://beian.miit.gov.cn/"
            target="_blank"
            rel="noopener noreferrer"
            className="font-mono tracking-wide tabular-nums text-default-400 transition-colors hover:text-default-700 hover:underline underline-offset-4"
          >
            陕ICP备2026039785号-1
          </a>
        </div>
      </div>
    </footer>
  )
}
