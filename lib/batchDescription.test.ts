import { describe, expect, it } from 'vitest'
import { adjustmentLine, batchTitle, splitBatchDescription } from './batchDescription'

const log = adjustmentLine('审核员甲', '2026-12-10 00:30', '会员费 hyfio→hyf；会议费 hyf→hyfa')

describe('batch description', () => {
  it('writes the adjustment line in the shape the review save has always used', () => {
    expect(log).toBe('管理员 审核员甲 2026-12-10 00:30 调整：会员费 hyfio→hyf；会议费 hyf→hyfa')
  })

  it('titles a batch with only the first line of the creator text', () => {
    expect(batchTitle(`会费类新词\n第二行说明\n${log}\n${log}`)).toBe('会费类新词')
    expect(batchTitle(log)).toBe('')
    expect(batchTitle(null)).toBe('')
  })

  it('splits the trailing adjustment lines from the creator text', () => {
    expect(splitBatchDescription(`会费类新词\n${log}\n${log}`)).toEqual({ userText: '会费类新词', adjustments: [log, log] })
    expect(splitBatchDescription('会费类新词')).toEqual({ userText: '会费类新词', adjustments: [] })
  })
})
