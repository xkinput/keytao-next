import { describe, expect, it } from 'vitest'
import {
  buildTransformMessages,
  detectLanguageHeuristic,
  parseTransformOutput,
} from '../aiTransform'

describe('detectLanguageHeuristic', () => {
  it.each([
    ['今天天气真好，我们去散步吧', 'zh'],
    ['Hello world, how are you?', 'en'],
    ['こんにちは、元気ですか？', 'ja'],
    ['안녕하세요 반갑습니다', 'ko'],
    ['Привет мир', 'ru'],
    ['12345 !!!', 'auto'],
  ])('detects %s as %s', (text, expected) => {
    expect(detectLanguageHeuristic(text)).toBe(expected)
  })
})

describe('buildTransformMessages', () => {
  it('builds polish prompt with default natural style', () => {
    const messages = buildTransformMessages({ mode: 'polish', text: '这个东西我觉得挺好用的' })
    expect(messages[0].role).toBe('system')
    expect(messages[0].content).toContain('文本润色助手')
    expect(messages[1].content).toContain('自然流畅')
    expect(messages[1].content).toContain('这个东西我觉得挺好用的')
  })

  it('builds translate prompt defaulting to English', () => {
    const messages = buildTransformMessages({ mode: 'translate', text: '明天下午两点开会' })
    expect(messages[0].content).toContain('精准翻译助手')
    expect(messages[1].content).toContain('英语 (English)')
    expect(messages[1].content).toContain('明天下午两点开会')
  })
})

describe('parseTransformOutput', () => {
  it('parses LANG header and translated body cleanly', () => {
    const parsed = parseTransformOutput('LANG:zh\nLet us meet at 2 PM tomorrow.', {
      mode: 'translate',
      text: '明天下午两点开会',
      targetLang: 'en',
    })
    expect(parsed).toEqual({
      result: 'Let us meet at 2 PM tomorrow.',
      mode: 'translate',
      detectedLang: 'zh',
      targetLang: 'en',
    })
  })

  it('falls back to heuristic language detection when LANG header is omitted', () => {
    const parsed = parseTransformOutput('```text\n"Tomorrow at 2 PM."\n```', {
      mode: 'translate',
      text: '明天下午两点。',
      targetLang: 'en',
    })
    expect(parsed).toEqual({
      result: 'Tomorrow at 2 PM.',
      mode: 'translate',
      detectedLang: 'zh',
      targetLang: 'en',
    })
  })

  it('parses polish output and preserves intentional multiline formatting', () => {
    const parsed = parseTransformOutput('第一点：按时推进。\n第二点：及时同步进度。', {
      mode: 'polish',
      text: '第一 按时推进\n第二 同步进度',
      style: 'formal',
    })
    expect(parsed).toEqual({
      result: '第一点：按时推进。\n第二点：及时同步进度。',
      mode: 'polish',
      detectedLang: 'zh',
      style: 'formal',
    })
  })

  it('returns null for NONE sentinel or unsafe/prompt-leaking output', () => {
    expect(parseTransformOutput('NONE', { mode: 'polish', text: '测试' })).toBeNull()
    expect(
      parseTransformOutput('作为人工智能，我无法回答。', { mode: 'polish', text: '测试' }),
    ).toBeNull()
  })
})
