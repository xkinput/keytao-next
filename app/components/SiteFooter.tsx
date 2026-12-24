import Link from 'next/link'

export default function SiteFooter() {
  return (
    <footer className="border-t border-default-200/70 bg-background/80 py-5 text-xs text-default-400">
      <div className="app-container flex flex-col items-center justify-between gap-2 sm:flex-row">
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <span>KeyTao 星空键道 · 开源免费</span>
          <span aria-hidden="true">·</span>
          <a
            href="https://keytao-docs.rea.ink/"
            target="_blank"
            rel="noopener noreferrer"
            className="transition-colors hover:text-foreground"
          >
            使用文档
          </a>
          <span aria-hidden="true">·</span>
          <Link href="/about" className="transition-colors hover:text-foreground">
            关于本站
          </Link>
        </div>
        <a
          href="https://beian.miit.gov.cn/"
          target="_blank"
          rel="noopener noreferrer"
          className="transition-colors hover:text-foreground"
        >
          陕ICP备2026039785号-1
        </a>
      </div>
    </footer>
  )
}
