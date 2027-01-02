export function computeVerticalAxisStep(barCount: number): number {
  if (barCount <= 7) return 1
  if (barCount <= 14) return 2
  return Math.ceil(barCount / 6)
}

export function formatGithubDeltaLabel(delta: number | null): string {
  if (delta === null) return '次日起统计'
  return `${Math.round(delta).toLocaleString('en-US')} 次`
}

export function formatActiveDaysAxisLabel(label: string): string {
  return label.includes('–') ? label.replace(/\s*天$/, '') : label
}
