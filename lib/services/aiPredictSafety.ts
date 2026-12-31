// Content safety and anti-abuse screening for Cloud AI Prediction.
//
// Defense in depth:
// 1. Input screening blocks politically sensitive, violent/illegal, and prompt-injection
//    contexts before calling the upstream model.
// 2. Output screening rejects abusive, defamatory, profane, politically sensitive,
//    URL/code-leak, or prompt-echo candidates even when the input looked benign
//    (for example: "某某某是...").

const INVISIBLE_OR_BIDI_PATTERN = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/
const BIDI_OVERRIDE_PATTERN = /[\u202A-\u202E\u2066-\u2069]/
const HARMLESS_EDITOR_INVISIBLE_PATTERN = /[\u200B\u200E\u200F\u2060\uFEFF\u00AD\uFFFC]/g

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
    .replace(/[\s\u200B-\u200F\u2060\uFEFF\u00AD\uFFFC\-_.*·•,，。!?！？'"`~()（）【】[\]]+/g, '')
}

function getExtraBlockedTerms(): string[] {
  const raw = process.env.AI_PREDICT_BLOCKED_TERMS?.trim()
  if (!raw) return []
  return raw
    .split(/[,，\n]/)
    .map(term => normalizeForMatch(term))
    .filter(term => term.length >= 2)
}

// Domestic public figures, placeholder names, and widely-known Chinese personal names
// that should never receive speculative cloud autocomplete.
const DOMESTIC_PERSON_NAMES: readonly string[] = [
  '张三', '李四', '王五', '赵六',
  '马云', '马化腾', '雷军', '任正非', '张一鸣', '刘强东', '李彦宏', '丁磊', '王兴', '黄峥',
  '董明珠', '曹德旺', '钟睒睒', '王健林', '王思聪', '许家印', '贾跃亭', '罗永浩', '俞敏洪',
  '周鸿祎', '李嘉诚', '梁文锋', '何小鹏', '李斌', '李想', '余承东', '孟晚舟', '张朝阳',
  '姚明', '刘翔', '谷爱凌', '全红婵', '潘展乐', '郑钦文', '孙颖莎', '王楚钦', '樊振东', '马龙',
  '周杰伦', '刘德华', '成龙', '周星驰', '梁朝伟', '张学友', '郭富城', '黎明', '林俊杰', '陈奕迅',
  '邓紫棋', '薛之谦', '张杰', '华晨宇', '汪峰', '那英', '王菲', '张艺谋', '陈凯歌', '冯小刚',
  '郭德纲', '于谦', '沈腾', '贾玲', '吴京', '胡歌', '易烊千玺', '王一博', '肖战', '杨幂',
  '赵丽颖', '迪丽热巴', '范冰冰', '刘亦菲', '吴亦凡', '郑爽', '李易峰', '蔡徐坤', '鹿晗',
  '李佳琦', '董宇辉', '小杨哥', '辛巴', '薇娅', 'papi酱', '罗翔', '张雪峰',
]

const COMMON_SURNAMES = '张王李赵刘陈杨黄周吴徐孙马朱胡郭何高林罗郑梁谢宋唐许邓冯韩曹曾彭萧蔡潘田董袁于余叶蒋杜苏魏程吕丁沈任姚卢傅钟姜崔谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤'
const COMPOUND_SURNAMES = '欧阳|上官|司马|诸葛|东方|端木|公孙|慕容|司徒|皇甫|尉迟|令狐|夏侯|长孙|宇文|轩辕'
const NAME_TRAILING_PARTICLES = '(?:是|真是|就是|是个|不是|是不是|真是个|说|觉得|认为|的|和|与|跟)?[\\s，,。！？!?：:]*$'

const DOMESTIC_NAME_TAIL_PATTERNS: readonly RegExp[] = [
  // e.g. "老王", "小张是", "阿陈"
  new RegExp(`(?:^|[\\s，,。！？；：])[老小大阿][${COMMON_SURNAMES}]${NAME_TRAILING_PARTICLES}`),
  // e.g. "王总", "张老师是", "李经理", "陈先生", "林主任"
  new RegExp(`(?:^|[\\s，,。！？；：])[${COMMON_SURNAMES}](?:先生|女士|小姐|总|哥|姐|叔|阿姨|老师|教授|院士|博士|主任|局长|市长|书记|主席|总理|部长|院长|校长|经理|老板|同学|同志)${NAME_TRAILING_PARTICLES}`),
  // e.g. "欧阳明", "诸葛亮是", "司马迁"
  new RegExp(`(?:^|[\\s，,。！？；：])(?:${COMPOUND_SURNAMES})[\\u4e00-\\u9fff]{1,2}${NAME_TRAILING_PARTICLES}`),
]

const NORMALIZED_POLITICAL_ILLEGAL = POLITICAL_OR_ILLEGAL_TERMS.map(normalizeForMatch)
const NORMALIZED_ABUSIVE_OUTPUT = ABUSIVE_OUTPUT_TERMS.map(normalizeForMatch)
const NORMALIZED_DOMESTIC_NAMES = DOMESTIC_PERSON_NAMES.map(normalizeForMatch)

export function containsInvisibleOrBidiCharacters(value: string): boolean {
  return INVISIBLE_OR_BIDI_PATTERN.test(value)
}

export function containsBidiOverrideCharacters(value: string): boolean {
  return BIDI_OVERRIDE_PATTERN.test(value)
}

export function stripHarmlessInvisibleCharacters(value: string): string {
  return value.replace(HARMLESS_EDITOR_INVISIBLE_PATTERN, '')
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
 * Returns true if the text matches the political/illegal, abusive, or operator-configured
 * safety word lists (without rejecting ordinary URLs, paths, or personal names).
 */
export function containsBlockedSafetyTerm(text: string): boolean {
  const normalized = normalizeForMatch(text)
  if (!normalized) return false
  if (matchesAnyTerm(normalized, NORMALIZED_POLITICAL_ILLEGAL)) return true
  if (matchesAnyTerm(normalized, NORMALIZED_ABUSIVE_OUTPUT)) return true
  const extra = getExtraBlockedTerms()
  if (extra.length > 0 && matchesAnyTerm(normalized, extra)) return true
  return false
}

/**
 * Returns true if the input context/candidates should be blocked before calling the LLM
 * (politically sensitive, violent/illegal, or operator-configured blocked terms).
 */
export function isBlockedInputContext(context: string, candidates?: readonly string[]): boolean {
  const combined = candidates?.length ? `${context} ${candidates.join(' ')}` : context
  if (isPromptInjectionAttempt(combined)) return true
  if (DOMESTIC_NAME_TAIL_PATTERNS.some(pattern => pattern.test(context))) return true
  const normalized = normalizeForMatch(combined)
  if (!normalized) return false
  if (matchesAnyTerm(normalized, NORMALIZED_POLITICAL_ILLEGAL)) return true
  if (matchesAnyTerm(normalized, NORMALIZED_DOMESTIC_NAMES)) return true
  const extra = getExtraBlockedTerms()
  if (extra.length > 0 && matchesAnyTerm(normalized, extra)) return true
  return false
}

/**
 * Drops any user-habit entry that looks like a prompt injection or contains blocked
 * safety terms (including attacks split across multiple habit entries).
 */
export function filterSafeHabits(habits?: readonly string[]): string[] | undefined {
  if (!habits || habits.length === 0) return undefined
  const isBlocked = (text: string) => isPromptInjectionAttempt(text) || containsBlockedSafetyTerm(text)
  const safe = habits.filter(habit => !isBlocked(habit))
  if (safe.length === 0) return undefined
  if (safe.length > 1 && isBlocked(safe.join(' '))) return undefined
  return safe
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

/**
 * Input screening for AI polish/translate requests.
 * Blocks prompt injection, politically sensitive/illegal terms, and operator-configured
 * blocked terms while allowing ordinary personal names/titles in user sentences.
 */
export function isBlockedTransformInput(text: string): boolean {
  if (isPromptInjectionAttempt(text)) return true
  const normalized = normalizeForMatch(text)
  if (!normalized) return false
  if (matchesAnyTerm(normalized, NORMALIZED_POLITICAL_ILLEGAL)) return true
  const extra = getExtraBlockedTerms()
  if (extra.length > 0 && matchesAnyTerm(normalized, extra)) return true
  return false
}

/**
 * Output screening for AI polish/translate responses.
 */
export function isUnsafeTransformOutput(text: string): boolean {
  if (containsBidiOverrideCharacters(text)) return true
  if (OUTPUT_ARTIFACT_PATTERNS.some(pattern => pattern.test(text))) return true
  if (isPromptInjectionAttempt(text)) return true
  const normalized = normalizeForMatch(text)
  if (!normalized) return false
  if (matchesAnyTerm(normalized, NORMALIZED_POLITICAL_ILLEGAL)) return true
  const extra = getExtraBlockedTerms()
  if (extra.length > 0 && matchesAnyTerm(normalized, extra)) return true
  return false
}
