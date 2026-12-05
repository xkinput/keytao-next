// @vitest-environment happy-dom

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import BatchStatusSummary from './BatchStatusSummary'

it.each([
  ['Submitted', 2, 1, '2/0/1', '通过 2 / 拒绝 0 / 待审核 1'],
  ['Published', 1, 0, '1/0', '通过 1 / 拒绝 0'],
] as const)('renders a single labeled count chip for %s', (status, approvedCount, pendingCount, numbers, label) => {
  const markup = document.createElement('div')
  markup.innerHTML = renderToStaticMarkup(createElement(BatchStatusSummary, {
    batch: { reviewStatus: status, approvedCount, rejectedCount: 0, pendingCount },
  }))

  const chips = markup.querySelectorAll('[aria-label]')
  expect(chips).toHaveLength(1)
  expect(chips[0].getAttribute('aria-label')).toBe(label)
  expect(chips[0].getAttribute('title')).toBe(label)
  expect(chips[0].textContent).toBe(numbers)
  expect(markup.textContent).not.toContain('已同步到 GitHub')
  if (status === 'Published') {
    expect(markup.querySelector('[title="已同步到 GitHub"]')?.textContent).toBe('已同步')
  }
})
