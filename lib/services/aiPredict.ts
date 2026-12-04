import { pinyin } from 'pinyin-pro'

const systemPrompt = '你是中文输入法的联想引擎。用户刚刚输入了一段上文，请预测接下来最可能输入的内容，只输出续写部分，不要重复上文。严格输出 JSON：{"items":[{"t":"文本","k":"w|p|s|e"}]}，共 6–8 项：2–3 个词(w)、2 个短句(p)、1–2 个长句(s)、1–2 个与语境相符的 emoji(e)。不要输出解释。'
const composingPrompt = '你是中文输入法的云候选引擎。用户正在输入，尚未上屏。给你上文、当前编码、当前方案的候选及其全拼。请结合上文，给出用户最可能想输入的 2–3 项完整内容（词或短句），每项必须以某个候选开头，可以比候选更长，按可能性从高到低排序。严格输出 JSON：{"items":[{"t":"文本","k":"w|p|s"}]}。不要输出解释。'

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
  const seen = new Set(candidates ?? [context])
  const limit = candidates ? 3 : 8
  for (const item of data.items) {
    if (!isRecord(item) || typeof item.t !== 'string' || typeof item.k !== 'string') continue
    const text = item.t.trim()
    const kind = kinds.get(item.k)
    if (!kind || !text || !text.isWellFormed() || [...text].length > 40 || seen.has(text)) continue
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
        temperature: 0.4,
        max_tokens: composing ? 128 : 256,
        stream: false,
        ...(config.disableThinking ? { thinking: { type: 'disabled' } } : {}),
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
