import { describe, expect, it } from 'vitest'
import {
  buildUsageSearchQuery,
  computeMonthlyAxisStep,
  computeVerticalAxisStep,
  formatActiveDaysAxisLabel,
  formatGithubDeltaLabel,
  formatPrevComparison,
  formatShortMonthZh,
  formatUpdatedAtZh,
  formatYearMonthZh,
  parseUsageSelectionFromSearch,
  shiftMonthKeyClient,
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
    expect(formatActiveDaysAxisLabel('22–31 天')).toBe('22–31')
  })

  it('formats updatedAt in Asia/Shanghai HH:mm and month labels', () => {
    expect(formatUpdatedAtZh('2027-01-02T13:58:12.000Z')).toBe('更新于 21:58')
    expect(formatUpdatedAtZh('2027-01-02T16:05:00.000Z')).toBe('更新于 00:05')
    expect(formatUpdatedAtZh('not-a-date')).toBeNull()
    expect(formatYearMonthZh('2027-01')).toBe('2027 年 1 月')
    expect(formatShortMonthZh('2027-01')).toBe('1 月')
    expect(shiftMonthKeyClient('2027-01', -1)).toBe('2026-12')
    expect(shiftMonthKeyClient('2026-12', 1)).toBe('2027-01')
  })

  it('formats period comparison labels for 上期, 上月, and 上月同期', () => {
    expect(formatPrevComparison(112, 100, '上期')).toBe('较上期 +12%')
    expect(formatPrevComparison(88, 100, '上月')).toBe('较上月 -12%')
    expect(formatPrevComparison(112, 100, '上月同期')).toBe('较上月同期 +12%')
    expect(formatPrevComparison(5, 0, '上月')).toBe('上月为 0')
    expect(formatPrevComparison(10, 10, '上月同期')).toBe('与上月同期持平')
    expect(formatPrevComparison(10, null, '上月')).toBeNull()
  })

  it('parses and serializes URL search parameters for range and month', () => {
    expect(parseUsageSelectionFromSearch('')).toEqual({ mode: 'days', days: 7 })
    expect(parseUsageSelectionFromSearch('?range=30')).toEqual({ mode: 'days', days: 30 })
    expect(parseUsageSelectionFromSearch('?range=90')).toEqual({ mode: 'days', days: 90 })
    expect(parseUsageSelectionFromSearch('?range=14')).toEqual({ mode: 'days', days: 7 })
    expect(parseUsageSelectionFromSearch('?month=2027-01')).toEqual({ mode: 'month', month: '2027-01' })
    expect(parseUsageSelectionFromSearch('?month=2027-13')).toEqual({ mode: 'days', days: 7 })

    expect(buildUsageSearchQuery({ mode: 'days', days: 30 })).toBe('?range=30')
    expect(buildUsageSearchQuery({ mode: 'month', month: '2027-01' })).toBe('?month=2027-01')
    expect(computeMonthlyAxisStep(4)).toBe(1)
    expect(computeMonthlyAxisStep(8)).toBe(2)
    expect(computeMonthlyAxisStep(12)).toBe(3)
  })

  it('parses and serializes optional platform query parameter with range and month', () => {
    expect(parseUsageSelectionFromSearch('?range=7&platform=ios')).toEqual({
      mode: 'days',
      days: 7,
      platform: 'ios',
    })
    expect(parseUsageSelectionFromSearch('?month=2027-01&platform=windows')).toEqual({
      mode: 'month',
      month: '2027-01',
      platform: 'windows',
    })
    expect(parseUsageSelectionFromSearch('?platform=macos')).toEqual({
      mode: 'days',
      days: 7,
      platform: 'macos',
    })
    expect(parseUsageSelectionFromSearch('?range=30&platform=unknown')).toEqual({
      mode: 'days',
      days: 30,
    })

    expect(buildUsageSearchQuery({ mode: 'days', days: 7, platform: 'ios' })).toBe('?range=7&platform=ios')
    expect(buildUsageSearchQuery({ mode: 'month', month: '2027-01', platform: 'windows' })).toBe(
      '?month=2027-01&platform=windows',
    )
  })
})
