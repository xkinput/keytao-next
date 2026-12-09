// Each admin review save appends one line in this shape; everything before those lines is the creator's own text.
const ADJUSTMENT_LINE = /^管理员 .+ \d{4}-\d{2}-\d{2} \d{2}:\d{2} 调整：/

export const adjustmentLine = (editorName: string, time: string, summary: string) =>
  `管理员 ${editorName} ${time} 调整：${summary}`.replace(/[\r\n]+/g, ' ')

/** Text a creator submits, minus every adjustment-shaped line: only the review save may write those. */
export const creatorText = (text: string) =>
  text.split('\n').filter(line => !ADJUSTMENT_LINE.test(line)).join('\n').trim()

/** Description built from user input: the first candidate creatorText leaves non-empty, else a constant without user text. */
export const describeBatch = (candidates: string[], fallback: string) =>
  candidates.map(creatorText).find(Boolean) || fallback

export function splitBatchDescription(description: string | null | undefined) {
  const lines = description ? description.split('\n') : []
  let end = lines.length
  // Blank lines and CRLF endings after the log must not hide it.
  while (end > 0 && (!lines[end - 1].trim() || ADJUSTMENT_LINE.test(lines[end - 1]))) end--
  return {
    userText: lines.slice(0, end).join('\n'),
    adjustments: lines.slice(end).map(line => line.trimEnd()).filter(Boolean),
  }
}

/** First line of the creator's text; empty when there is none so callers keep their fallback. */
export const batchTitle = (description: string | null | undefined) =>
  splitBatchDescription(description).userText.trim().split('\n')[0].trim()
