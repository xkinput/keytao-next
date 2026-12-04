import { describe, expect, it } from 'vitest'
import { parsePrediction } from '../aiPredict'

describe('parsePrediction', () => {
  it('reads the first JSON object through fences, nesting, and string braces', () => {
    const text = '保留"{内容}"和\\}'
    const first = JSON.stringify({ items: [{ t: text, k: 'p' }] })
    const later = JSON.stringify({ items: [{ t: '忽略', k: 'w' }] })
    const content = '说明 {示例}\n```json\n' + first + '\n```\n' + later

    expect(parsePrediction(content, '上文')).toEqual([{ text, kind: 'phrase' }])
  })

  it('maps known kinds and drops invalid, repeated, and empty suggestions in order', () => {
    const content = JSON.stringify({
      items: [
        null,
        { t: 42, k: 'w' },
        { t: '上文 ', k: 's' },
        { t: ' ', k: 'e' },
        { t: '未知类别', k: 'toString' },
        { t: '\uD800', k: 'w' },
        { t: ' 词 ', k: 'w' },
        { t: '词', k: 'p' },
        { t: '短句', k: 'p' },
        { t: ' 一句更长的话。', k: 's' },
        { t: '😊', k: 'e' },
      ],
    })

    expect(parsePrediction(content, '上文')).toEqual([
      { text: '词', kind: 'word' },
      { text: '短句', kind: 'phrase' },
      { text: '一句更长的话。', kind: 'sentence' },
      { text: '😊', kind: 'emoji' },
    ])
  })

  it('keeps forty-scalar text and caps the result at eight items', () => {
    const fortyScalars = '𠮷'.repeat(40)
    const candidates = Array.from({ length: 9 }, (_, index) => ({ t: '候选' + index, k: 'w' }))
    const content = JSON.stringify({
      items: [{ t: fortyScalars + '字', k: 'w' }, { t: fortyScalars, k: 'w' }, ...candidates],
    })

    expect(parsePrediction(content, '上文')).toEqual([
      { text: fortyScalars, kind: 'word' },
      ...candidates.slice(0, 7).map(candidate => ({ text: candidate.t, kind: 'word' })),
    ])
  })

  it.each([null, 'no JSON', '{"items": [', '{"items": {}}'])('returns no items for invalid content %j', content => {
    expect(parsePrediction(content, '上文')).toEqual([])
  })
})
