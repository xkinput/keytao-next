import { describe, expect, it } from 'vitest'
import { assignChainCodes, groupCodeChains } from './reviewChainCodes'

const free = () => false

describe('assignChainCodes', () => {
  it('gives the shortest code to the row dragged first and shifts the rest along their own series', () => {
    const fee = { id: 1, code: 'hyfio', series: ['hyf', 'hyfi', 'hyfio'] }
    const member = { id: 2, code: 'hyf', series: ['hyf', 'hyfa', 'hyfao'] }
    expect(assignChainCodes([member, fee], free)).toEqual(new Map([[2, 'hyf'], [1, 'hyfi']]))
    // Dragging 会员费 above: it takes hyf, the displaced word moves to its own next code, never hyfi.
    expect(assignChainCodes([fee, member], free)).toEqual(new Map([[1, 'hyf'], [2, 'hyfa']]))
  })

  it('skips codes occupied outside the chain', () => {
    const rows = [
      { id: 1, code: 'hyfio', series: ['hyf', 'hyfi', 'hyfio'] },
      { id: 2, code: 'hyf', series: ['hyf', 'hyfa'] },
    ]
    expect(assignChainCodes(rows, code => code === 'hyf')).toEqual(new Map([[1, 'hyfi'], [2, 'hyfa']]))
  })

  it('leaves a row without a code instead of reusing a taken one when its own series is full', () => {
    const first = { id: 1, code: 'abc', series: ['ab', 'abc'] }
    const second = { id: 2, code: 'ab', series: ['ab'] }
    expect(assignChainCodes([first, second], free)).toEqual(new Map([[1, 'ab'], [2, null]]))
    // The current code is no fallback when it is live outside the chain, nor when there is no series.
    const live = { id: 3, code: 'zz', series: ['zz'] }
    expect(assignChainCodes([live], code => code === 'zz')).toEqual(new Map([[3, null]]))
    const unknown = { id: 4, code: 'zz', series: [] }
    expect(assignChainCodes([unknown], free)).toEqual(new Map([[4, null]]))
  })
})

describe('groupCodeChains', () => {
  it('groups prefix-connected codes of one type only', () => {
    const rows = [
      { id: 1, code: 'hyfio', type: 'Phrase' },
      { id: 2, code: 'abcd', type: 'Phrase' },
      { id: 3, code: 'hyf', type: 'Phrase' },
      { id: 4, code: 'hyfa', type: 'Phrase' },
      { id: 5, code: 'hyf', type: 'Single' },
    ]
    const ids = groupCodeChains(rows).map(chain => chain.map(row => row.id))
    expect(ids).toEqual(expect.arrayContaining([[3, 4, 1], [2], [5]]))
    expect(ids).toHaveLength(3)
  })
})
