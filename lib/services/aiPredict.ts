import { pinyin } from 'pinyin-pro'

const systemPrompt = '中文输入法联想：续写3-5条紧接上文的自然短词或短语（2-12字，不重复上文末尾，不单出标点）。若上文是诗词、名言警句、成语俗语或固定搭配，优先给出准确下句或常规组合；日常语境优先直接衔接短词（2-8字），仅在必须断句时带标点加内容，情绪明显时最多附1个emoji。每行一条，无编号无解释。'
const composingPrompt = '中文输入法云候选：以第1候选为主要起点，结合上文和编码补全2-4条更长自然的词或短语（2-12字，必须以列表中某候选开头且更长，不单出标点）。优先匹配诗词名句、成语俗语和固定搭配，其次给出高频日常补全。每行一条，无编号无解释。'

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

const COMPOSING_PROMPT_CANDIDATE_LIMIT = 3

export function toTonelessPinyin(text: string): string {
  return pinyin(text, { toneType: 'none', type: 'array' }).join(' ')
}

export function buildPredictionMessages(context: string, composing?: PredictionComposition) {
  if (composing) {
    const candidates = composing.candidates
      .slice(0, COMPOSING_PROMPT_CANDIDATE_LIMIT)
      .map((candidate, index) => `${index + 1}.${candidate}(${toTonelessPinyin(candidate)})`)
      .join(' ')
    return [
      { role: 'system', content: composingPrompt },
      { role: 'user', content: `上文:${context || '无'}\n编码:${composing.input}\n候选:${candidates}` },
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

function inferLineKind(text: string): PredictionItem['kind'] | null {
  if (/[\p{L}\p{N}]/u.test(text)) {
    return [...text].length <= 4 ? 'word' : 'phrase'
  }
  if (/\p{Extended_Pictographic}/u.test(text) && !/^[\p{P}\s]+$/u.test(text)) {
    return 'emoji'
  }
  return null
}

function parsePlainLines(content: string): { t: string; k: PredictionItem['kind'] }[] {
  const trimmed = content.trim()
  if (!trimmed || trimmed.startsWith('{') || trimmed.startsWith('[')) return []
  const raw: { t: string; k: PredictionItem['kind'] }[] = []
  for (const line of trimmed.split(/\r?\n/)) {
    const cleaned = line
      .trim()
      .replace(/^(?:\d+[.、)）]\s*|[-*•]\s+)/, '')
      .trim()
    if (!cleaned || cleaned.startsWith('```') || cleaned.startsWith('{') || cleaned.startsWith('}')) continue
    const kind = inferLineKind(cleaned)
    if (!kind) continue
    raw.push({ t: cleaned, k: kind })
  }
  return raw
}

export function parsePrediction(content: unknown, context: string, candidates?: readonly string[]): PredictionItem[] {
  if (typeof content !== 'string') return []
  const data = firstJsonObject(content)
  const jsonItems = isRecord(data) && Array.isArray(data.items) ? data.items : null
  const entries: { text: string; kind: PredictionItem['kind'] }[] = []

  if (jsonItems) {
    for (const item of jsonItems) {
      if (!isRecord(item) || typeof item.t !== 'string' || typeof item.k !== 'string') continue
      const kind = kinds.get(item.k)
      if (!kind) continue
      entries.push({ text: item.t.trim(), kind })
    }
  } else {
    for (const item of parsePlainLines(content)) {
      entries.push({ text: item.t, kind: item.k })
    }
  }

  const items: PredictionItem[] = []
  const seen = new Set([context, ...(candidates ?? [])])
  const limit = candidates ? 4 : 5
  const maxLength = candidates ? 40 : 20
  for (const { text, kind } of entries) {
    if (!text || !text.isWellFormed() || [...text].length > maxLength || seen.has(text)) continue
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
        max_tokens: composing ? 44 : 56,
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
