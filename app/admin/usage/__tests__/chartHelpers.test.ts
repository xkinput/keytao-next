import { describe, expect, it } from 'vitest'
import {
  computeVerticalAxisStep,
  formatActiveDaysAxisLabel,
  formatGithubDeltaLabel,
} from '../chartHelpers'

describe('admin usage chart helpers', () => {
  it('computes vertical bar x-axis step from the actual number of drawn bars', () => {
    expect(computeVerticalAxisStep(7)).toBe(1)
    expect(computeVerticalAxisStep(11)).toBe(2)
    expect(computeVerticalAxisStep(14)).toBe(2)
    expect(computeVerticalAxisStep(30)).toBe(5)
    expect(computeVerticalAxisStep(90)).toBe(15)
  })

  it('formats null GitHub delta as 次日起统计 and numeric deltas with 次', () => {
    expect(formatGithubDeltaLabel(null)).toBe('次日起统计')
    expect(formatGithubDeltaLabel(0)).toBe('0 次')
    expect(formatGithubDeltaLabel(1234)).toBe('1,234 次')
  })

  it('omits 天 from crowded multi-day active-days bucket axis labels', () => {
    expect(formatActiveDaysAxisLabel('1 天')).toBe('1 天')
    expect(formatActiveDaysAxisLabel('7 天')).toBe('7 天')
    expect(formatActiveDaysAxisLabel('15–30 天')).toBe('15–30')
    expect(formatActiveDaysAxisLabel('31–60 天')).toBe('31–60')
    expect(formatActiveDaysAxisLabel('61–90 天')).toBe('61–90')
    expect(formatActiveDaysAxisLabel('15–21 天')).toBe('15–21')
    expect(formatActiveDaysAxisLabel('22–30 天')).toBe('22–30')
  })
})
