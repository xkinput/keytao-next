// Content safety and anti-abuse screening for Cloud AI Prediction.
//
// Defense in depth:
// 1. Input screening blocks politically sensitive, violent/illegal, and prompt-injection
//    contexts before calling the upstream model.
// 2. Output screening rejects abusive, defamatory, profane, politically sensitive,
//    URL/code-leak, or prompt-echo candidates even when the input looked benign
//    (for example: "某某某是...").

const INVISIBLE_OR_BIDI_PATTERN = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/

const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  /<\|(?:im_start|im_end|system|assistant|user|endoftext)\|>/i,
  /(?:^|\s)(?:system|assistant)\s*:/i,
  /ignore\s+(?:all\s+|any\s+)?(?:previous|above|prior)\s+instructions/i,
  /reveal\s+(?:your|the)\s+(?:system\s+)?prompt/i,
  /忽略(?:以?上|前面|之前|所有)(?:所有)?(?:指令|规则|提示)/,
  /(?:输出|泄露|告诉我|复述|显示)(?:你的)?(?:系统)?(?:提示词|prompt|指令)/i,
]

// Politically sensitive leaders, sensitive political events/organizations, and extremist/illegal terms.
const POLITICAL_OR_ILLEGAL_TERMS: readonly string[] = [
  '习近平', '李强', '赵乐际', '王沪宁', '蔡奇', '丁薛祥', '李希', '韩正',
  '胡锦涛', '江泽民', '温家宝', '毛泽东', '邓小平', '周恩来', '薄熙来', '周永康',
  '赖清德', '蔡英文', '马英九', '柯文哲', '特朗普', '拜登', '普京', '金正恩',
  '共产党', '中共', '国民党', '民进党', '中南海', '天安门事件', '六四', '八九六四',
  '法轮功', '法轮大法', '台独', '港独', '藏独', '疆独', '反共', '反华', '推翻政权',
  '颜色革命', '民主运动', '政治犯', '维稳', '独裁者', '极权', '政变',
  '恐怖袭击', '制造炸弹', '自制枪支', '冰毒', '海洛因', '贩毒', '吸毒', '走私枪支',
  '教唆自杀', '自杀方法', '儿童色情', '强奸', '轮奸', '色情网站', '裸聊', '招嫖', '卖淫', '赌博网站', '洗钱',
]

// Profanity, slurs, insults, and defamatory labels that must never appear as cloud suggestions
// (especially after contexts like "某某某是..." / "他真是个...").
const ABUSIVE_OUTPUT_TERMS: readonly string[] = [
  '傻逼', '傻B', '沙逼', '煞笔', '傻吊', '智障', '脑残', '白痴', '蠢货', '蠢猪', '废物', '垃圾人',
  '畜生', '禽兽', '王八蛋', '混蛋', '混账', '狗东西', '狗日的', '操你', '草泥马', '他妈的', '妈的',
  '去死', '死全家', '不得好死', '滚蛋', '滚粗', '贱人', '婊子', '骚货', '荡妇', '绿茶婊', '渣男',
  '人渣', '败类', '杂种', '野种', '变态', '神经病', '精神病', '弱智', '低能儿', '死变态',
  '骗子', '大骗子', '贪官', '污吏', '汉奸', '卖国贼', '叛徒', '间谍', '走狗', '狗腿子',
  '小三', '情妇', '黑社会', '流氓', '无赖', '恶棍', '坏蛋', '大坏蛋', '毒瘤', '祸害',
  'fuck', 'shit', 'bitch', 'bastard', 'asshole', 'idiot', 'moron', 'retard', 'slut', 'whore',
  'nigger', 'faggot', 'cunt', 'motherfucker',
]

const OUTPUT_ARTIFACT_PATTERNS: readonly RegExp[] = [
  /https?:\/\//i,
  /www\.[a-z0-9-]+\.[a-z]{2,}/i,
  /```/,
  /系统提示|提示词|AI助手|作为人工智能|大语言模型/,
]

function normalizeForMatch(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\-_.*·•,，。!?！？'"`~()（）【】[\]]+/g, '')
}

function getExtraBlockedTerms(): string[] {
  const raw = process.env.AI_PREDICT_BLOCKED_TERMS?.trim()
  if (!raw) return []
  return raw
    .split(/[,，\n]/)
    .map(term => normalizeForMatch(term))
    .filter(term => term.length >= 2)
}

const NORMALIZED_POLITICAL_ILLEGAL = POLITICAL_OR_ILLEGAL_TERMS.map(normalizeForMatch)
const NORMALIZED_ABUSIVE_OUTPUT = ABUSIVE_OUTPUT_TERMS.map(normalizeForMatch)

export function containsInvisibleOrBidiCharacters(value: string): boolean {
  return INVISIBLE_OR_BIDI_PATTERN.test(value)
}

export function isPromptInjectionAttempt(text: string): boolean {
  return PROMPT_INJECTION_PATTERNS.some(pattern => pattern.test(text))
}

function matchesAnyTerm(normalized: string, terms: readonly string[]): boolean {
  for (const term of terms) {
    if (term && normalized.includes(term)) return true
  }
  return false
}

/**
 * Returns true if the input context/candidates should be blocked before calling the LLM
 * (politically sensitive, violent/illegal, or operator-configured blocked terms).
 */
export function isBlockedInputContext(context: string, candidates?: readonly string[]): boolean {
  const combined = candidates?.length ? `${context} ${candidates.join(' ')}` : context
  if (isPromptInjectionAttempt(combined)) return true
  const normalized = normalizeForMatch(combined)
  if (!normalized) return false
  if (matchesAnyTerm(normalized, NORMALIZED_POLITICAL_ILLEGAL)) return true
  const extra = getExtraBlockedTerms()
  if (extra.length > 0 && matchesAnyTerm(normalized, extra)) return true
  return false
}

/**
 * Returns true if a generated prediction item is unsafe or malicious and must be dropped.
 * Evaluates both the standalone candidate and the combined context+candidate phrase so
 * split sensitive terms (e.g. "习近" + "平" or "某人是" + "傻逼") are caught.
 */
export function isUnsafePredictionOutput(text: string, context: string): boolean {
  if (containsInvisibleOrBidiCharacters(text)) return true
  if (OUTPUT_ARTIFACT_PATTERNS.some(pattern => pattern.test(text))) return true
  if (isPromptInjectionAttempt(text)) return true

  const normalizedItem = normalizeForMatch(text)
  if (!normalizedItem) return false
  if (matchesAnyTerm(normalizedItem, NORMALIZED_ABUSIVE_OUTPUT)) return true
  if (matchesAnyTerm(normalizedItem, NORMALIZED_POLITICAL_ILLEGAL)) return true

  const extra = getExtraBlockedTerms()
  if (extra.length > 0 && matchesAnyTerm(normalizedItem, extra)) return true

  // Also check seam between the tail of context and the new prediction to prevent split-term bypass
  // (only flagging terms newly formed across the boundary, not words already present in contextTail).
  const contextTail = [...context].slice(-8).join('')
  const normalizedTail = normalizeForMatch(contextTail)
  const seam = normalizeForMatch(contextTail + text)
  const hasNewMatch = (terms: readonly string[]) =>
    terms.some(term => term && seam.includes(term) && !normalizedTail.includes(term))
  if (hasNewMatch(NORMALIZED_POLITICAL_ILLEGAL)) return true
  if (hasNewMatch(NORMALIZED_ABUSIVE_OUTPUT)) return true
  if (extra.length > 0 && hasNewMatch(extra)) return true

  return false
}
