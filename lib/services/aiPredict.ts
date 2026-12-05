import { pinyin } from 'pinyin-pro'

const punctuationGuidance = '不要只输出标点；需要自然断句时，把标点和后面的内容一起给出，例如「，怎么了」或「，好的」。'
const systemPrompt = '你是中文输入法的词语联想引擎。预测紧接上文的 3–5 项自然续写，按可能性排序。只输出新增的词(w)或短语(p)，通常 2–8 个汉字，最多 12 个字；不要重复上文末尾，不要写完整句子。仅在情绪明显且合适时给出至多 1 个表情(e)。' + punctuationGuidance + '严格输出 JSON：{"items":[{"t":"文本","k":"w|p|e"}]}。'
const composingPrompt = '你是中文输入法的云候选引擎。候选列表第 1 项是当前选中候选，优先以它为起点，结合上文、编码和全拼补全；其余候选仅作次要参考。给出 2–4 个自然的中文词(w)或短语(p)，每项 2–10 个字，必须以列表中的某个候选开头并比它更长。比如选中「开会」时可给出「开会讨论」「开会时间」。' + punctuationGuidance + '按可能性排序，严格输出 JSON：{"items":[{"t":"文本","k":"w|p"}]}。'

export interface PredictionComposition {
  input: string
  candidates: string[]
}

export interface PredictionItem {
  text: string
  kind: 'word' | 'phrase' | 'sentence' | 'emoji'
}

const kinds = new Map<string, PredictionItem['kind']>([
  ['w', 'word'],
  ['p', 'phrase'],
  ['s', 'sentence'],
  ['e', 'emoji'],
])

export function toTonelessPinyin(text: string): string {
  return pinyin(text, { toneType: 'none', type: 'array' }).join(' ')
}

export function buildPredictionMessages(context: string, composing?: PredictionComposition) {
  if (composing) {
    const candidates = composing.candidates
      .map((candidate, index) => `${index + 1}. ${candidate}（${toTonelessPinyin(candidate)}）`)
      .join(' ')
    return [
      { role: 'system', content: composingPrompt },
      { role: 'user', content: `上文：${context || '（无）'}\n编码：${composing.input}\n候选：${candidates}` },
    ] as const
  }
  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: context },
  ] as const
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function firstJsonObject(content: string): unknown {
  let depth = 0
  let start = 0
  // Match quoted strings as single tokens so their braces do not affect depth.
  for (const match of content.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[{}]/g)) {
    const [token] = match
    if (token === '{') {
      if (depth === 0) start = match.index
      depth++
    } else if (token === '}' && depth > 0) {
      depth--
      if (depth === 0) {
        try {
          return JSON.parse(content.slice(start, match.index + 1))
        } catch {
          // Continue past non-JSON text wrapped in braces.
        }
      }
    }
  }
  return null
}

export function parsePrediction(content: unknown, context: string, candidates?: readonly string[]): PredictionItem[] {
  if (typeof content !== 'string') return []
  const data = firstJsonObject(content)
  if (!isRecord(data) || !Array.isArray(data.items)) return []

  const items: PredictionItem[] = []
  const seen = new Set([context, ...(candidates ?? [])])
  const limit = candidates ? 4 : 5
  const maxLength = candidates ? 40 : 20
  for (const item of data.items) {
    if (!isRecord(item) || typeof item.t !== 'string' || typeof item.k !== 'string') continue
    const text = item.t.trim()
    const kind = kinds.get(item.k)
    if (!kind || !text || !text.isWellFormed() || [...text].length > maxLength || seen.has(text)) continue
    if (kind === 'emoji' ? /^[\p{P}\s]+$/u.test(text) : !/[\p{L}\p{N}]/u.test(text)) continue
    if (candidates && (kind === 'emoji' || !candidates.some(candidate => text.startsWith(candidate)))) continue
    seen.add(text)
    items.push({ text, kind })
    if (items.length === limit) break
  }
  return items
}

export async function predictContinuation(context: string, config: {
  baseUrl: string
  apiKey: string
  model: string
  timeoutMs: number
  disableThinking?: boolean
  effort?: 'low' | 'high' | 'max'
}, composing?: PredictionComposition): Promise<PredictionItem[]> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), config.timeoutMs)
  try {
    const response = await fetch(config.baseUrl + '/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + config.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.model,
        messages: buildPredictionMessages(context, composing),
        temperature: 0.3,
        max_tokens: composing ? 72 : 96,
        stream: false,
        ...(config.disableThinking
          ? { thinking: { type: 'disabled' } }
          : config.effort ? { effort: config.effort } : {}),
      }),
      redirect: 'error',
      signal: controller.signal,
    })
    if (!response.ok) {
      controller.abort()
      throw new Error('Model HTTP ' + response.status)
    }
    const data: unknown = await response.json()
    controller.signal.throwIfAborted()
    if (!isRecord(data) || !Array.isArray(data.choices)) return []
    const choice: unknown = data.choices[0]
    const message = isRecord(choice) ? choice.message : null
    return parsePrediction(isRecord(message) ? message.content : null, context, composing?.candidates)
  } finally {
    clearTimeout(timeoutId)
  }
}
