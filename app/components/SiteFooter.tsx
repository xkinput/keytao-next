import Link from 'next/link'

export default function SiteFooter() {
  return (
    <footer className="border-t border-divider bg-content1/70 py-6 text-xs text-default-500 backdrop-blur-md">
      <div className="app-container flex flex-col items-center justify-center gap-2.5 px-4 text-center sm:px-20">
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <span>KeyTao 星空键道 · 开源免费</span>
          <span aria-hidden="true" className="text-default-300">·</span>
          <a
            href="https://keytao-docs.rea.ink/"
            target="_blank"
            rel="noopener noreferrer"
            className="transition-colors hover:text-foreground"
          >
            使用文档
          </a>
          <span aria-hidden="true" className="text-default-300">·</span>
          <Link href="/about" className="transition-colors hover:text-foreground">
            关于本站
          </Link>
        </div>
        <a
          href="https://beian.miit.gov.cn/"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center rounded-full border border-divider bg-content2/75 px-3 py-1 font-medium tabular-nums text-default-600 transition-colors hover:border-primary/45 hover:text-foreground"
        >
          陕ICP备2026039785号-1
        </a>
      </div>
    </footer>
  )
}
