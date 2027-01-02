// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicMarketListItem } from '@/lib/services/marketBrowse'
import type { PublicMarketItem } from '@/lib/services/market'
import type { ResolvedMarketPreview } from '@/lib/services/marketPreviews'

const linkCalls: Array<{ href: string; prefetch?: boolean }> = []
const routerBackMock = vi.fn()
const routerRefreshMock = vi.fn()

vi.mock('next/link', () => ({
  default: (props: {
    href: string
    prefetch?: boolean
    children?: React.ReactNode
    className?: string
    onClick?: React.MouseEventHandler<HTMLAnchorElement>
  }) => {
    linkCalls.push({ href: props.href, prefetch: props.prefetch })
    return createElement(
      'a',
      { href: props.href, className: props.className, onClick: props.onClick },
      props.children,
    )
  },
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    back: routerBackMock,
    refresh: routerRefreshMock,
  }),
}))

const SAMPLE_THEME: PublicMarketItem = {
  id: 'thm_firstsnow1',
  kind: 'theme',
  name: '初雪',
  description: '浅蓝雪景主题',
  formatVersion: 3,
  contentHash: 'a'.repeat(64),
  contentBytes: 512,
  downloadCount: 120,
  likeCount: 15,
  publishedAt: '2026-12-01T00:00:00.000Z',
  author: { id: 'author_1', name: 'Rea' },
}

const SAMPLE_KEYBOARD: PublicMarketItem = {
  ...SAMPLE_THEME,
  id: 'kbd_default01',
  kind: 'keyboard',
  name: '26 键键盘',
}

const SAMPLE_SCHEME: PublicMarketListItem = {
  ...SAMPLE_THEME,
  id: 'sch_wubi8601',
  kind: 'scheme',
  name: '五笔86',
  preview: null,
  scheme: {
    schemaCount: 1,
    entryCount: 5000,
    hasScripts: false,
    version: '1.0',
    author: 'Rea',
  },
}

const SAMPLE_THEME_PREVIEW: ResolvedMarketPreview = {
  files: {
    card: { url: 'https://cdn.example/card.webp', width: 720, height: 592 },
    'pc-light': { url: 'https://cdn.example/pc-light.webp', width: 932, height: 251 },
    'pc-dark': { url: 'https://cdn.example/pc-dark.webp', width: 932, height: 251 },
    'phone-light': { url: 'https://cdn.example/phone-light.webp', width: 780, height: 576 },
    'phone-dark': { url: 'https://cdn.example/phone-dark.webp', width: 780, height: 576 },
  },
}

const SAMPLE_KEYBOARD_PREVIEW: ResolvedMarketPreview = {
  files: {
    card: { url: 'https://cdn.example/kb-card.webp', width: 720, height: 468 },
    'letters-light': { url: 'https://cdn.example/letters-light.webp', width: 780, height: 476 },
    'letters-dark': { url: 'https://cdn.example/letters-dark.webp', width: 780, height: 476 },
  },
}

beforeEach(() => {
  linkCalls.length = 0
  vi.clearAllMocks()
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('MarketCard prefetch={false} (Finding 4)', () => {
  it('passes prefetch={false} on both theme/keyboard and scheme card links', async () => {
    const { MarketCard } = await import('./MarketCard')
    const { MarketInstallProvider } = await import('./MarketInstallProvider')

    renderToStaticMarkup(
      createElement(
        MarketInstallProvider,
        null,
        createElement(MarketCard, {
          item: { ...SAMPLE_THEME, preview: SAMPLE_THEME_PREVIEW },
        }),
        createElement(MarketCard, { item: SAMPLE_SCHEME }),
      ),
    )

    expect(linkCalls).toHaveLength(2)
    expect(linkCalls[0].prefetch).toBe(false)
    expect(linkCalls[1].prefetch).toBe(false)
  })
})

describe('native <dialog> with showModal() (Finding 3)', () => {
  it('renders MarketDetailDialog using a native <dialog> element and calls showModal()', async () => {
    const { MarketDetailDialog } = await import('./MarketDetailDialog')
    const { MarketInstallProvider } = await import('./MarketInstallProvider')

    const showModalSpy = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '')
    })
    const closeSpy = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open')
    })
    HTMLDialogElement.prototype.showModal = showModalSpy
    HTMLDialogElement.prototype.close = closeSpy

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    await act(async () => {
      root.render(
        createElement(
          MarketInstallProvider,
          null,
          createElement(MarketDetailDialog, {
            detail: { item: SAMPLE_THEME, preview: SAMPLE_THEME_PREVIEW, schemeInfo: null },
          }),
        ),
      )
    })

    const dialog = container.querySelector('dialog')
    expect(dialog).not.toBeNull()
    expect(showModalSpy).toHaveBeenCalledTimes(1)

    await act(async () => {
      root.unmount()
    })
  })

  it('opens the install sheet immediately as a native <dialog> on ?install=1 and removes the param', async () => {
    const { MarketDetailView } = await import('./MarketDetailView')
    const { MarketInstallProvider } = await import('./MarketInstallProvider')

    const showModalSpy = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '')
    })
    const closeSpy = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open')
    })
    HTMLDialogElement.prototype.showModal = showModalSpy
    HTMLDialogElement.prototype.close = closeSpy

    window.history.replaceState(null, '', '/market/thm_firstsnow1?install=1')

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    await act(async () => {
      root.render(
        createElement(
          MarketInstallProvider,
          null,
          createElement(MarketDetailView, {
            item: SAMPLE_THEME,
            preview: SAMPLE_THEME_PREVIEW,
            schemeInfo: null,
          }),
        ),
      )
    })

    const dialog = container.querySelector('dialog')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('没有打开 KeyTao？')
    expect(showModalSpy).toHaveBeenCalledTimes(1)
    expect(window.location.search).toBe('')

    await act(async () => {
      root.unmount()
    })
  })
})

describe('MarketPreviewImage pre-hydration broken image fallback (Finding 7)', () => {
  it('switches to placeholder when <img> is already complete with naturalWidth === 0 on mount', async () => {
    const { MarketPreviewImage } = await import('./MarketPreviewImage')

    const completeGetter = vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true)
    const naturalWidthGetter = vi
      .spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get')
      .mockReturnValue(0)

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    try {
      await act(async () => {
        root.render(
          createElement(MarketPreviewImage, {
            image: { url: 'https://cdn.example/broken.webp', width: 720, height: 592 },
            alt: '损坏预览',
          }),
        )
      })

      expect(container.querySelector('img')).toBeNull()
      expect(container.textContent).toContain('预览图生成中')
    } finally {
      await act(async () => {
        root.unmount()
      })
      completeGetter.mockRestore()
      naturalWidthGetter.mockRestore()
    }
  })
})

describe('2x natural preview sizing and placeholder proportions (Repair 7)', () => {
  it('caps detail preview images at width / 2 without stretching to a fixed 560px maximum', async () => {
    const { MarketDetailView } = await import('./MarketDetailView')
    const { MarketInstallProvider } = await import('./MarketInstallProvider')

    const themeHtml = renderToStaticMarkup(
      createElement(
        MarketInstallProvider,
        null,
        createElement(MarketDetailView, {
          item: SAMPLE_THEME,
          preview: SAMPLE_THEME_PREVIEW,
          schemeInfo: null,
        }),
      ),
    )

    const wrap = document.createElement('div')
    wrap.innerHTML = themeHtml
    const imgs = Array.from(wrap.querySelectorAll('img'))
    expect(imgs).toHaveLength(2)
    expect(imgs[0].style.maxWidth).toBe('466px')
    expect(imgs[0].className).not.toContain('max-w-[560px]')
    expect(imgs[1].style.maxWidth).toBe('390px')

    const kbHtml = renderToStaticMarkup(
      createElement(
        MarketInstallProvider,
        null,
        createElement(MarketDetailView, {
          item: SAMPLE_KEYBOARD,
          preview: SAMPLE_KEYBOARD_PREVIEW,
          schemeInfo: null,
        }),
      ),
    )
    const kbWrap = document.createElement('div')
    kbWrap.innerHTML = kbHtml
    const kbImg = kbWrap.querySelector('img')
    expect(kbImg?.style.maxWidth).toBe('390px')
  })

  it('uses updated placeholder proportions (PC ~482 wide, phone 390/288, keyboard 390/238)', async () => {
    const { MarketDetailView } = await import('./MarketDetailView')
    const { MarketInstallProvider } = await import('./MarketInstallProvider')

    const themeHtml = renderToStaticMarkup(
      createElement(
        MarketInstallProvider,
        null,
        createElement(MarketDetailView, {
          item: SAMPLE_THEME,
          preview: null,
          schemeInfo: null,
        }),
      ),
    )
    expect(themeHtml).toContain('max-w-[482px]')
    expect(themeHtml).toContain('aspect-[390/288]')
    expect(themeHtml).not.toContain('aspect-[780/416]')

    const kbHtml = renderToStaticMarkup(
      createElement(
        MarketInstallProvider,
        null,
        createElement(MarketDetailView, {
          item: SAMPLE_KEYBOARD,
          preview: null,
          schemeInfo: null,
        }),
      ),
    )
    expect(kbHtml).toContain('aspect-[390/238]')
    expect(kbHtml).not.toContain('aspect-[780/416]')
  })
})
