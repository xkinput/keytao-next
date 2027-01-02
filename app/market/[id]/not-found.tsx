import Link from 'next/link'
import { IconBuildingStore } from '@tabler/icons-react'

export default function MarketItemNotFound() {
  return (
    <main className="min-h-dvh pb-16 pt-12 sm:pt-16">
      <div className="app-container max-w-md">
        <div className="surface-panel flex flex-col items-center gap-4 rounded-2xl px-6 py-12 text-center">
          <IconBuildingStore className="h-10 w-10 text-default-400" aria-hidden="true" />
          <h1 className="text-lg font-bold text-foreground">这个作品已下架</h1>
          <Link
            href="/market"
            className="inline-flex h-9 items-center justify-center rounded-xl bg-content2 px-4 text-sm font-semibold text-foreground transition-colors hover:bg-content3"
          >
            返回在线市场
          </Link>
        </div>
      </div>
    </main>
  )
}
