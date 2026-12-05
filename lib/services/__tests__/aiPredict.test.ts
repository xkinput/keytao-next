import { describe, expect, it } from 'vitest'
import { parsePrediction, toTonelessPinyin } from '../aiPredict'

describe('toTonelessPinyin', () => {
  it.each([
    ['今天', 'jin tian'],
    ['金田', 'jin tian'],
    ['今天A1!😊', 'jin tian A 1 ! 😊'],
  ])('converts %s to %s', (text, expected) => {
    expect(toTonelessPinyin(text)).toBe(expected)
  })
})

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

  it('keeps twenty-scalar post-commit text and caps the result at five items', () => {
    const twentyScalars = '𠮷'.repeat(20)
    const candidates = Array.from({ length: 9 }, (_, index) => ({ t: '候选' + index, k: 'w' }))
    const content = JSON.stringify({
      items: [{ t: twentyScalars + '字', k: 'w' }, { t: twentyScalars, k: 'w' }, ...candidates],
    })

    expect(parsePrediction(content, '上文')).toEqual([
      { text: twentyScalars, kind: 'word' },
      ...candidates.slice(0, 4).map(candidate => ({ text: candidate.t, kind: 'word' })),
    ])
  })

  it('accepts contextual alternatives and extensions in composing mode while removing context and candidate duplicates', () => {
    const context = '我想写一个'
    const content = JSON.stringify({
      items: [
        { t: context, k: 'p' },
        { t: '监控', k: 'w' },
        { t: '接口', k: 'w' },
        { t: '接口文档', k: 'p' },
        { t: '监控系统', k: 'p' },
        { t: '😊', k: 'e' },
      ],
    })

    expect(parsePrediction(content, context, ['监控', '进口'])).toEqual([
      { text: '接口', kind: 'word' },
      { text: '接口文档', kind: 'phrase' },
      { text: '监控系统', kind: 'phrase' },
    ])
  })

  it.each([
    { mode: 'post-commit', candidates: undefined },
    { mode: 'composing', candidates: ['，', '？'] },
  ])('keeps punctuation with meaningful content in $mode mode', ({ candidates }) => {
    const content = JSON.stringify({ items: [
      ...[',', '，', '。', '？', '！', '、', '…', '；', '：', '.', '?', '!', '， …', '，＋'].map(t => ({ t, k: 'p' })),
      { t: '。', k: 'e' },
      { t: '，怎么了', k: 'p' },
      { t: '？什么时候', k: 'p' },
    ] })

    expect(parsePrediction(content, '上文', candidates)).toEqual([
      { text: '，怎么了', kind: 'phrase' },
      { text: '？什么时候', kind: 'phrase' },
    ])
  })

  it('parses compact newline-delimited output, strips list prefixes, drops bare punctuation, and infers kinds', () => {
    const content = [
      '1. ，你呢？',
      '2、公司',
      '- 顺便透透气',
      '，',
      '。',
      '😊',
      '公司',
    ].join('\n')

    expect(parsePrediction(content, '上文')).toEqual([
      { text: '，你呢？', kind: 'word' },
      { text: '公司', kind: 'word' },
      { text: '顺便透透气', kind: 'phrase' },
      { text: '😊', kind: 'emoji' },
    ])
  })

  it.each([null, '', '   ', '，\n。', '{"items": [', '{"items": {}}'])('returns no items for invalid content %j', content => {
    expect(parsePrediction(content, '上文')).toEqual([])
  })
})
