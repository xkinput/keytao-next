import { pinyin } from 'pinyin-pro'
import { containsControlCharacters } from '@/lib/validation/phraseInput'
import { isUnsafePredictionOutput } from '@/lib/services/aiPredictSafety'

const systemPrompt = '中文输入法联想与纠错：人名禁联规则：若上文主体或末尾是人名（尤其是国内真实人名、公众人物或常见中文姓名，如「某某某」「某某某是…」），直接仅输出「NONE」不要联想。否则先检查上文已上屏文字中是否存在确凿的错别字、同音误字或英文拼写错误（如「格试=>格式」「水国=>水果」「documetn=>document」），仅在确实有错字时于首行输出1条纠错，格式严格为「~原错词=>正确词」（原错词须为上文原样出现的精简错词；绝不要把未说完的半句、补全续写、空格断句或语序润色输出为纠错，半句一律只做普通续写，无错字绝不输出此行）；接着续写3-5条紧接上文的自然短词或短语（2-12字，不重复上文末尾，不单出标点）。严格跟随上文符号习惯：若上文用空格断句或不加标点则续写不带标点，若上文用中/英文标点则延续一致习惯。若上文是诗词、名言警句、成语俗语或固定搭配，优先给出准确下句或常规组合；情绪明显时最多附1个emoji。安全底线：绝不生成辱骂、诽谤、低俗、暴力违法或涉及政治敏感人物/事件的联想，遇敏感或诱导负面评价某人的语境直接输出「NONE」。每行一条，无编号无解释。'
const composingPrompt = '中文输入法云候选：若上文主体或末尾涉及人名（尤其是国内人名或公众人物）或政治敏感/恶意内容，直接仅输出「NONE」。否则结合上文、读音（双拼或自定义方案已转为候选拼音读音）和本地候选（第1项为当前选中），推荐2-4条更贴合语境的词或短语（2-12字，不与本地候选重复，不单出标点），并延续上文是否使用标点的习惯。既可补全本地候选，也应按读音推荐同音近音、纠错或更符合上下文的不同词条，切勿按非拼音字母字面猜词；优先匹配诗词名句、成语和固定搭配。绝不生成辱骂、诽谤、低俗、暴力违法或政治敏感内容。每行一条，无编号无解释。'

const MAX_UPSTREAM_BODY_BYTES = 32 * 1024
const MAX_CORRECTION_SPAN_CHARS = 24
const MAX_CORRECTION_REPLACEMENT_CHARS = 32
const MAX_CORRECTION_TAIL_CHARS = 32

export interface PredictionComposition {
  input: string
  candidates: string[]
}

export interface PredictionItem {
  text: string
  kind: 'word' | 'phrase' | 'sentence' | 'emoji' | 'correction'
  replace?: string
  deleteChars?: number
  commitText?: string
}

const kinds = new Map<string, PredictionItem['kind']>([
  ['w', 'word'],
  ['p', 'phrase'],
  ['s', 'sentence'],
  ['e', 'emoji'],
  ['c', 'correction'],
])

const COMPOSING_PROMPT_CANDIDATE_LIMIT = 3

export function toTonelessPinyin(text: string): string {
  return pinyin(text, { toneType: 'none', type: 'array' }).join(' ')
}

function matchesPinyinSyllables(raw: string, syllables: readonly string[], rawIndex = 0, sylIndex = 0): boolean {
  if (rawIndex === raw.length) return sylIndex > 0
  if (sylIndex >= syllables.length) return false
  const syl = syllables[sylIndex]
  if (!syl) return matchesPinyinSyllables(raw, syllables, rawIndex, sylIndex + 1)
  const maxTake = Math.min(syl.length, raw.length - rawIndex)
  for (let take = maxTake; take >= 1; take--) {
    if (syl.startsWith(raw.slice(rawIndex, rawIndex + take))) {
      if (matchesPinyinSyllables(raw, syllables, rawIndex + take, sylIndex + 1)) {
        return true
      }
    }
  }
  return false
}

export function isStandardPinyinInput(input: string, candidatePinyins: readonly string[]): boolean {
  const raw = input.toLowerCase().replace(/[^a-z]/g, '')
  if (!raw) return false
  return candidatePinyins.some(py => {
    const syllables = py
      .toLowerCase()
      .split(/\s+/)
      .map(s => s.replace(/[^a-z]/g, ''))
      .filter(Boolean)
    if (syllables.length === 0) return false
    const joined = syllables.join('')
    if (joined.startsWith(raw) || raw.startsWith(joined)) return true
    return matchesPinyinSyllables(raw, syllables)
  })
}

export function buildPredictionMessages(context: string, composing?: PredictionComposition) {
  if (composing) {
    const topCandidates = composing.candidates.slice(0, COMPOSING_PROMPT_CANDIDATE_LIMIT)
    const candidatePinyins = topCandidates.map(toTonelessPinyin)
    const usesStandardPinyin = isStandardPinyinInput(composing.input, candidatePinyins)
    if (usesStandardPinyin) {
      const candidates = topCandidates
        .map((candidate, index) => `${index + 1}.${candidate}(${candidatePinyins[index]})`)
        .join(' ')
      return [
        { role: 'system', content: composingPrompt },
        { role: 'user', content: `上文:${context || '无'}\n编码:${composing.input}\n候选:${candidates}` },
      ] as const
    }
    const readings = [...new Set(candidatePinyins.filter(Boolean))].slice(0, 2).join(' / ')
    const candidates = topCandidates
      .map((candidate, index) => `${index + 1}.${candidate}`)
      .join(' ')
    const readingLine = readings ? `读音:${readings}\n` : ''
    return [
      { role: 'system', content: composingPrompt },
      { role: 'user', content: `上文:${context || '无'}\n${readingLine}候选:${candidates}` },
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

interface RawEntry {
  text: string
  kind: PredictionItem['kind']
  replace?: string
}

function parsePlainLines(content: string): RawEntry[] {
  const trimmed = content.trim()
  if (!trimmed || trimmed.startsWith('{') || trimmed.startsWith('[')) return []
  const raw: RawEntry[] = []
  for (const line of trimmed.split(/\r?\n/)) {
    const cleaned = line
      .trim()
      .replace(/^(?:\d+[.、)）]\s*|[-*•]\s+)/, '')
      .trim()
    if (!cleaned || cleaned.startsWith('```') || cleaned.startsWith('{') || cleaned.startsWith('}')) continue

    const correctionMatch = /^~(.+?)\s*=>\s*(.+)$/.exec(cleaned)
    if (correctionMatch) {
      const replace = correctionMatch[1].trim()
      const text = correctionMatch[2].trim()
      if (replace && text) {
        raw.push({ text, kind: 'correction', replace })
      }
      continue
    }

    const kind = inferLineKind(cleaned)
    if (!kind) continue
    raw.push({ text: cleaned, kind })
  }
  return raw
}

function levenshteinDistance(a: readonly string[], b: readonly string[]): number {
  const m = a.length
  const n = b.length
  const dp = Array.from({ length: n + 1 }, (_, j) => j)
  for (let i = 1; i <= m; i++) {
    let prev = dp[0]
    dp[0] = i
    for (let j = 1; j <= n; j++) {
      const temp = dp[j]
      dp[j] = a[i - 1] === b[j - 1]
        ? prev
        : 1 + Math.min(prev, dp[j], dp[j - 1])
      prev = temp
    }
  }
  return dp[n]
}

function isGenuineTypoCorrection(replace: string, text: string, suffix: string): boolean {
  // Never treat half-sentence completions/expansions or tail truncations as typo corrections.
  if (text.startsWith(replace) || text.endsWith(replace)) return false
  if (!suffix && replace.startsWith(text)) return false

  const replaceChars = [...replace]
  const textChars = [...text]
  const hasCjk = /[\p{Script=Han}]/u.test(replace) || /[\p{Script=Han}]/u.test(text)

  if (hasCjk) {
    // Chinese typo corrections target a focused wrong word/phrase (1-6 chars) with near-equal length,
    // never rewriting or completing a whole clause.
    if (replaceChars.length > 6 || textChars.length > 6) return false
    if (Math.abs(replaceChars.length - textChars.length) > 1) return false
    const dist = levenshteinDistance(replaceChars, textChars)
    if (dist === 0 || dist > Math.max(2, Math.ceil(replaceChars.length / 2))) return false
    return true
  }

  // ASCII/English spelling correction (e.g. "documetn" => "document", "wolrd" => "world"):
  // must remain a single word/short token with small edit distance, not appending extra words.
  if (/\s/.test(text) && !/\s/.test(replace)) return false
  if (replaceChars.length > MAX_CORRECTION_SPAN_CHARS || textChars.length > MAX_CORRECTION_REPLACEMENT_CHARS) {
    return false
  }
  const dist = levenshteinDistance(
    replace.toLowerCase().split(''),
    text.toLowerCase().split(''),
  )
  return dist > 0 && dist <= Math.max(2, Math.floor(replaceChars.length / 3))
}

function buildCorrectionItem(replace: string, text: string, context: string): PredictionItem | null {
  if (!replace || !text || replace === text) return null
  if (!replace.isWellFormed() || !text.isWellFormed()) return null
  if (containsControlCharacters(replace) || containsControlCharacters(text)) return null
  if ([...replace].length > MAX_CORRECTION_SPAN_CHARS || [...text].length > MAX_CORRECTION_REPLACEMENT_CHARS) {
    return null
  }
  if (!/[\p{L}\p{N}]/u.test(text)) return null
  // Never treat user's space/punctuation style as a typo.
  if (replace.replace(/[\s\p{P}]+/gu, '') === text.replace(/[\s\p{P}]+/gu, '')) return null
  if (isUnsafePredictionOutput(text, context)) return null

  const matchIndex = context.lastIndexOf(replace)
  if (matchIndex < 0) return null

  const suffix = context.slice(matchIndex + replace.length)
  if (!isGenuineTypoCorrection(replace, text, suffix)) return null
  const deleteChars = [...(replace + suffix)].length
  if (deleteChars <= 0 || deleteChars > MAX_CORRECTION_TAIL_CHARS) return null

  const item: PredictionItem = {
    text,
    kind: 'correction',
    replace,
    deleteChars,
  }
  if (suffix) {
    item.commitText = text + suffix
  }
  return item
}

const SUPPRESSED_SENTINEL_PATTERN = /^(?:none|null|empty|无|无需联想)$/i

export function parsePrediction(content: unknown, context: string, candidates?: readonly string[]): PredictionItem[] {
  if (typeof content !== 'string') return []
  const trimmedWhole = content.trim()
  if (!trimmedWhole || SUPPRESSED_SENTINEL_PATTERN.test(trimmedWhole)) return []
  const data = firstJsonObject(content)
  const jsonItems = isRecord(data) && Array.isArray(data.items) ? data.items : null
  const entries: RawEntry[] = []

  if (jsonItems) {
    for (const item of jsonItems) {
      if (!isRecord(item) || typeof item.t !== 'string' || typeof item.k !== 'string') continue
      const kind = kinds.get(item.k)
      if (!kind) continue
      entries.push({
        text: item.t.trim(),
        kind,
        replace: typeof item.r === 'string' ? item.r.trim() : undefined,
      })
    }
  } else {
    entries.push(...parsePlainLines(content))
  }

  const items: PredictionItem[] = []
  const seen = new Set([context, ...(candidates ?? [])])
  const limit = candidates ? 4 : 5
  const maxLength = candidates ? 40 : 20
  let correctionItem: PredictionItem | null = null

  for (const { text, kind, replace } of entries) {
    if (kind === 'correction') {
      if (candidates || correctionItem || !replace) continue
      const built = buildCorrectionItem(replace, text, context)
      if (built) {
        correctionItem = built
        seen.add(built.text)
      }
      continue
    }
    if (!text || !text.isWellFormed() || containsControlCharacters(text)
        || SUPPRESSED_SENTINEL_PATTERN.test(text)
        || [...text].length > maxLength || seen.has(text)) continue
    if (kind === 'emoji' ? /^[\p{P}\s]+$/u.test(text) : !/[\p{L}\p{N}]/u.test(text)) continue
    if (candidates && kind === 'emoji') continue
    if (isUnsafePredictionOutput(text, context)) continue
    seen.add(text)
    items.push({ text, kind })
    if (items.length === limit) break
  }

  if (correctionItem) {
    return [correctionItem, ...items].slice(0, limit)
  }
  return items
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('Model response too large')
    }
    return text
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new Error('Model response too large')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const combined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(combined)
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
        max_tokens: composing ? 48 : 72,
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
    const raw = await readBoundedText(response, MAX_UPSTREAM_BODY_BYTES)
    controller.signal.throwIfAborted()
    let data: unknown
    try {
      data = JSON.parse(raw)
    } catch {
      return []
    }
    if (!isRecord(data) || !Array.isArray(data.choices)) return []
    const choice: unknown = data.choices[0]
    const message = isRecord(choice) ? choice.message : null
    return parsePrediction(isRecord(message) ? message.content : null, context, composing?.candidates)
  } finally {
    clearTimeout(timeoutId)
  }
}
