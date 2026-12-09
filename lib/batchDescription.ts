// Each admin review save appends one line in this shape; everything before those lines is the creator's own text.
const ADJUSTMENT_LINE = /^管理员 .+ \d{4}-\d{2}-\d{2} \d{2}:\d{2} 调整：/

export const adjustmentLine = (editorName: string, time: string, summary: string) =>
  `管理员 ${editorName} ${time} 调整：${summary}`.replace(/[\r\n]+/g, ' ')

export function splitBatchDescription(description: string | null | undefined) {
  const lines = description ? description.split('\n') : []
  let end = lines.length
  while (end > 0 && ADJUSTMENT_LINE.test(lines[end - 1])) end--
  return { userText: lines.slice(0, end).join('\n'), adjustments: lines.slice(end) }
}

/** First line of the creator's text; empty when there is none so callers keep their fallback. */
export const batchTitle = (description: string | null | undefined) =>
  splitBatchDescription(description).userText.trim().split('\n')[0].trim()
