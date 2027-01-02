// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { InstallShowcase } from './InstallShowcase'

describe('InstallShowcase', () => {
  it('renders the film tab first and active in SSR HTML with cover priority', () => {
    const html = renderToStaticMarkup(createElement(InstallShowcase))
    const root = document.createElement('div')
    root.innerHTML = html

    const tabs = [...root.querySelectorAll('[role="tab"]')]
    expect(tabs.map(tab => tab.textContent?.trim())).toEqual([
      '视频',
      '总览',
      '主题编辑',
      '按键特效',
      '键盘与候选',
      '方案与引擎',
      'AI',
    ])
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    expect(tabs[1].getAttribute('aria-selected')).toBe('false')

    // No light/dark theme toggle on the film tab
    expect(root.querySelector('[aria-label="预览浅深色切换"]')).toBeNull()

    // Cover preload carries high priority
    const preload = root.querySelector('link[rel="preload"][as="image"]')
    expect(preload?.getAttribute('href')).toBe('/images/keytao-app/4.0.0/film-cover.webp')
    expect(preload?.getAttribute('fetchpriority')).toBe('high')

    // Video element stays playable and keeps poster even without JS
    const video = root.querySelector('video')
    expect(video).not.toBeNull()
    expect(video?.hasAttribute('controls')).toBe(true)
    expect(video?.hasAttribute('playsinline')).toBe(true)
    expect(video?.hasAttribute('autoplay')).toBe(false)
    expect(video?.getAttribute('preload')).toBe('none')
    expect(video?.getAttribute('poster')).toBe('/images/keytao-app/4.0.0/film-cover.webp')
    expect(video?.getAttribute('aria-label')).toBe('KeyTao 输入法 4.0 介绍视频')

    const source = video?.querySelector('source')
    expect(source?.getAttribute('src')).toBe('https://dl.keytao.rea.ink/media/4.0.0/keytao-4.0.mp4')
    expect(source?.getAttribute('type')).toBe('video/mp4')

    expect(root.textContent).toContain(
      '54 秒看完 4.0：13 套主题、按键特效、手写、语音、联想和在线市场。'
    )
  })

  it('pauses the film when leaving the tab, drops priority on overview images, and keeps keyboard tab navigation', async () => {
    const container = document.body.appendChild(document.createElement('div'))
    const root = createRoot(container)
    const pauseSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'pause')
      .mockImplementation(() => undefined)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

    try {
      await act(() => root.render(createElement(InstallShowcase)))

      const filmTab = container.querySelector<HTMLButtonElement>('#install-tab-film')!
      const overviewTab = container.querySelector<HTMLButtonElement>('#install-tab-overview')!
      expect(container.querySelector('video')).not.toBeNull()
      expect(container.querySelector('[aria-label="预览浅深色切换"]')).toBeNull()

      // Switch from film to overview via ArrowRight keyboard navigation
      await act(() => {
        filmTab.focus()
        filmTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      })

      expect(pauseSpy).toHaveBeenCalled()
      expect(overviewTab.getAttribute('aria-selected')).toBe('true')
      expect(document.activeElement).toBe(overviewTab)
      expect(container.querySelector('video')).toBeNull()
      expect(container.querySelector('[aria-label="预览浅深色切换"]')).not.toBeNull()

      // Overview images must not carry high priority
      const overviewImgs = [...container.querySelectorAll('#install-panel-overview img')]
      expect(overviewImgs).toHaveLength(2)
      for (const img of overviewImgs) {
        expect(img.getAttribute('fetchpriority')).toBeNull()
        expect(img.getAttribute('loading')).toBe('lazy')
      }

      // Home returns to the first tab (film) and End jumps to AI
      await act(() => {
        overviewTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
      })
      const aiTab = container.querySelector<HTMLButtonElement>('#install-tab-ai')!
      expect(aiTab.getAttribute('aria-selected')).toBe('true')

      await act(() => {
        aiTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
      })
      expect(filmTab.getAttribute('aria-selected')).toBe('true')
      expect(container.querySelector('video')).not.toBeNull()
    } finally {
      pauseSpy.mockRestore()
      await act(() => root.unmount())
      container.remove()
      vi.unstubAllGlobals()
    }
  })
})
