'use client'

import { useState } from 'react'
import {
  IconArrowRight,
  IconBolt,
  IconCloud,
  IconDeviceDesktop,
  IconDeviceMobile,
  IconPencil,
  IconShieldCheck,
} from '@tabler/icons-react'

type ExampleStyle = 'natural' | 'formal' | 'concise' | 'friendly'

const STYLE_SAMPLES: { key: ExampleStyle; label: string; desc: string; output: string }[] = [
  {
    key: 'natural',
    label: '自然流畅',
    desc: '修正语病错字，保持原本语气',
    output: '能帮我看一下这个报错吗？我排查了半天还没找到原因。',
  },
  {
    key: 'formal',
    label: '正式专业',
    desc: '适合邮件、汇报与商务沟通',
    output: '烦请协助排查此项报错，目前已定位一段时间但暂未查明原因，感谢支持。',
  },
  {
    key: 'concise',
    label: '简洁精炼',
    desc: '去除冗余表达，保留核心信息',
    output: '请帮忙排查这个报错，暂未定位到原因。',
  },
  {
    key: 'friendly',
    label: '友好亲切',
    desc: '柔和礼貌，适合群聊与协作',
    output: '麻烦有空帮我看看这个报错呀，我折腾半天没找着原因，谢谢啦～',
  },
]

const TRANSLATE_SAMPLES = [
  { lang: '英语 EN', text: 'Could you help me look into this error? I spent a while debugging it without luck.' },
  { lang: '日语 JA', text: 'このエラーを確認していただけますか？しばらく調査しましたが原因が分かりませんでした。' },
  { lang: '韩语 KO', text: '이 오류 좀 확인해 주실 수 있나요? 한참 찾아봤는데 원인을 못 찾았습니다.' },
  { lang: '法语 FR', text: "Pourriez-vous m'aider à examiner cette erreur ? J'ai cherché un moment sans trouver la cause." },
  { lang: '德语 DE', text: 'Könnten Sie sich diesen Fehler bitte ansehen? Ich habe lange gesucht, aber die Ursache nicht gefunden.' },
  { lang: '西班牙语 ES', text: '¿Podrías ayudarme a revisar este error? Llevo un rato buscándolo y no encuentro la causa.' },
  { lang: '俄语 RU', text: 'Не могли бы вы помочь с этой ошибкой? Я долго искал причину, но так и не нашёл.' },
  { lang: '中文 ZH', text: '自动识别外语原文并地道译为简体中文，保留代码变量与换行。' },
]

export function AiFeatureExamples() {
  const [selectedStyle, setSelectedStyle] = useState<ExampleStyle>('formal')
  const activeStyleSample = STYLE_SAMPLES.find(item => item.key === selectedStyle) ?? STYLE_SAMPLES[0]

  return (
    <section aria-labelledby="ai-examples-heading" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="ai-examples-heading" className="text-lg font-bold text-foreground sm:text-xl">
            核心功能点与真实使用举例
          </h2>
          <p className="mt-0.5 text-xs text-default-500 sm:text-sm">
            每个能力都直接嵌入输入流程，以下均为实际输入前后的效果示例与触发方式
          </p>
        </div>
      </div>

      {/* Feature Grid: 2x2 Asymmetric Concrete Examples */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* Card 1: 边输边译 & 边输边润色 */}
        <article className="surface-panel flex flex-col justify-between gap-4 rounded-2xl p-5">
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/12 text-primary">
                  <IconBolt className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <h3 className="text-base font-semibold text-foreground">边输边译 &amp; 边输边润色</h3>
                  <p className="text-xs text-default-500">停顿 0.5 秒自动出结果，不用切任何软件</p>
                </div>
              </div>
              <span className="shrink-0 rounded-md border border-primary/25 bg-primary/8 px-2 py-0.5 text-[11px] font-semibold text-primary">
                高频推荐
              </span>
            </div>

            <div className="space-y-2 rounded-xl border border-default-200/80 bg-background/75 p-3.5 text-xs">
              <div className="space-y-1">
                <span className="text-[11px] font-medium text-default-400">你在聊天框打中文</span>
                <p className="font-medium text-foreground">「明天的评审会改到下午三点，麻烦提前看下文档」</p>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-primary">
                <IconArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                实时浮条自动输出译文，一键替换上屏
              </div>
              <p className="rounded-lg bg-primary/8 px-2.5 py-2 font-medium text-foreground">
                Tomorrow&apos;s review meeting is moved to 3:00 PM. Please check the doc in advance.
              </p>
            </div>
          </div>

          <div className="space-y-1.5 border-t border-default-200/70 pt-3 text-xs text-default-600">
            <div className="flex items-center gap-1.5">
              <IconDeviceDesktop className="h-3.5 w-3.5 shrink-0 text-default-400" aria-hidden="true" />
              <span>
                macOS：<kbd className="rounded bg-content2 px-1.5 py-0.5 font-mono text-[11px]">⌃⌥T</kbd> 边译 ·{' '}
                <kbd className="rounded bg-content2 px-1.5 py-0.5 font-mono text-[11px]">⌃⌥P</kbd> 边润 ·{' '}
                <kbd className="rounded bg-content2 px-1.5 py-0.5 font-mono text-[11px]">⌃⌥↩</kbd> 替换
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <IconDeviceMobile className="h-3.5 w-3.5 shrink-0 text-default-400" aria-hidden="true" />
              <span>iOS / Android：键盘工具栏点「AI」→ 点「⚡ 边打边译」→ 点「替换」</span>
            </div>
          </div>
        </article>

        {/* Card 2: 原地错字修复 & 预编辑中英纠偏 */}
        <article className="surface-panel flex flex-col justify-between gap-4 rounded-2xl p-5">
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/12 text-primary">
                  <IconShieldCheck className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <h3 className="text-base font-semibold text-foreground">原地错字修复 &amp; 英文拼写纠偏</h3>
                  <p className="text-xs text-default-500">已上屏同音错字与未上屏拼写错误一键修好</p>
                </div>
              </div>
              <span className="shrink-0 rounded-md border border-default-200 bg-content2 px-2 py-0.5 text-[11px] font-medium text-default-600">
                免退格
              </span>
            </div>

            <div className="space-y-2.5 rounded-xl border border-default-200/80 bg-background/75 p-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-default-700">
                  这个接口的返回<span className="mx-0.5 text-danger underline decoration-wavy">格试</span>不太对
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 font-semibold">
                  <span className="text-danger line-through">格试</span>
                  <span className="text-default-400">→</span>
                  <span className="text-primary">格式</span>
                </span>
              </div>
              <div className="h-px bg-default-200/70" />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-default-700">
                  预编辑输入 <code className="font-mono text-primary underline">Documetn</code>
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 font-mono font-semibold">
                  <span className="text-danger line-through">Documetn</span>
                  <span className="text-default-400">→</span>
                  <span className="text-primary">Document</span>
                </span>
              </div>
            </div>
          </div>

          <div className="space-y-1.5 border-t border-default-200/70 pt-3 text-xs text-default-600">
            <div className="flex items-center gap-1.5">
              <IconDeviceDesktop className="h-3.5 w-3.5 shrink-0 text-default-400" aria-hidden="true" />
              <span>
                PC 端：浮出错词对比卡后按 <kbd className="rounded bg-content2 px-1.5 py-0.5 font-mono text-[11px]">Tab</kbd> 原地替换，无需退格
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <IconDeviceMobile className="h-3.5 w-3.5 shrink-0 text-default-400" aria-hidden="true" />
              <span>移动端：轻点键盘上方带删除线的纠错胶囊，自动删改错字</span>
            </div>
          </div>
        </article>

        {/* Card 3: 云端智能联想与整句续写 */}
        <article className="surface-panel flex flex-col justify-between gap-4 rounded-2xl p-5">
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/12 text-primary">
                  <IconCloud className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <h3 className="text-base font-semibold text-foreground">云端智能联想与上下文续写</h3>
                  <p className="text-xs text-default-500">结合上文语境预测下文词组与整句</p>
                </div>
              </div>
              <span className="shrink-0 rounded-md border border-default-200 bg-content2 px-2 py-0.5 text-[11px] font-medium text-default-600">
                五端全支持
              </span>
            </div>

            <div className="space-y-2 rounded-xl border border-default-200/80 bg-background/75 p-3.5 text-xs">
              <div className="text-default-600">
                输入上文：<span className="font-medium text-foreground">「今天天气」</span> / <span className="font-medium text-foreground">「周末准备去」</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded-md bg-primary/14 px-2 py-1 font-semibold text-primary">1 真不错</span>
                <span className="rounded-md bg-content2 px-2 py-1 text-default-700">2 挺好的</span>
                <span className="rounded-md bg-content2 px-2 py-1 text-default-700">3 有点冷</span>
              </div>
              <p className="text-[11px] leading-relaxed text-default-500">
                支持自定义触发方式（停顿自动 / 按空格触发）及延迟时间（200–1500 ms），采用两阶段确认协议：输入打断、超时或无建议时不扣额度。
              </p>
            </div>
          </div>

          <div className="space-y-1.5 border-t border-default-200/70 pt-3 text-xs text-default-600">
            <div className="flex items-center gap-1.5">
              <IconDeviceDesktop className="h-3.5 w-3.5 shrink-0 text-default-400" aria-hidden="true" />
              <span>
                PC 端：<kbd className="rounded bg-content2 px-1.5 py-0.5 font-mono text-[11px]">Tab</kbd> 上屏首位 ·{' '}
                <kbd className="rounded bg-content2 px-1.5 py-0.5 font-mono text-[11px]">1-8</kbd> 选词 ·{' '}
                <kbd className="rounded bg-content2 px-1.5 py-0.5 font-mono text-[11px]">Esc</kbd> 关闭
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <IconDeviceMobile className="h-3.5 w-3.5 shrink-0 text-default-400" aria-hidden="true" />
              <span>移动端：键盘上方滑出悬浮云条，轻点胶囊补全上屏</span>
            </div>
          </div>
        </article>

        {/* Card 4: AI 润色与翻译面板（4 种风格 · 8 国语言） */}
        <article className="surface-panel flex flex-col justify-between gap-4 rounded-2xl p-5">
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/12 text-primary">
                  <IconPencil className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <h3 className="text-base font-semibold text-foreground">AI 润色与翻译面板</h3>
                  <p className="text-xs text-default-500">4 种语气风格一键切换 · 8 国语言自动检测互译</p>
                </div>
              </div>
              <span className="shrink-0 rounded-md border border-default-200 bg-content2 px-2 py-0.5 text-[11px] font-medium text-default-600">
                替换/插入/复制
              </span>
            </div>

            {/* Interactive 4-Style Comparison right in the card */}
            <div className="space-y-2 rounded-xl border border-default-200/80 bg-background/75 p-3.5 text-xs">
              <div className="text-[11px] text-default-400">
                原句：<span className="text-default-700">「能不能帮我看下这个报错，我搞了半天没找到原因」</span>
              </div>
              <div className="flex flex-wrap gap-1">
                {STYLE_SAMPLES.map(item => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setSelectedStyle(item.key)}
                    className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      selectedStyle === item.key
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-content2 text-default-600 hover:text-foreground'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <div className="rounded-lg bg-primary/8 px-2.5 py-2 text-foreground">
                <div className="font-medium leading-relaxed">{activeStyleSample.output}</div>
                <div className="mt-1 text-[10.5px] text-default-500">{activeStyleSample.desc}</div>
              </div>
            </div>
          </div>

          <div className="space-y-1.5 border-t border-default-200/70 pt-3 text-xs text-default-600">
            <div className="flex items-center gap-1.5">
              <IconDeviceDesktop className="h-3.5 w-3.5 shrink-0 text-default-400" aria-hidden="true" />
              <span>
                macOS：选中文字或输完一句按 <kbd className="rounded bg-content2 px-1.5 py-0.5 font-mono text-[11px]">⌃⌥A</kbd> 呼出完整浮窗
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <IconDeviceMobile className="h-3.5 w-3.5 shrink-0 text-default-400" aria-hidden="true" />
              <span>iOS / Android：点键盘工具栏「AI」，面板内自由切风格或语种</span>
            </div>
          </div>
        </article>
      </div>

      {/* Compact 8-Language Translation Strip */}
      <details className="surface-panel group rounded-2xl px-5 py-3.5">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-foreground">
          <span>查看全部 8 国语言翻译示例（中 / 英 / 日 / 韩 / 法 / 德 / 西 / 俄）</span>
          <span className="text-xs font-normal text-primary group-open:hidden">展开示例</span>
          <span className="hidden text-xs font-normal text-default-500 group-open:inline">收起</span>
        </summary>
        <div className="mt-3 grid grid-cols-1 gap-2 border-t border-default-200/70 pt-3 sm:grid-cols-2">
          {TRANSLATE_SAMPLES.map(item => (
            <div
              key={item.lang}
              className="rounded-xl border border-default-200/70 bg-background/70 px-3 py-2 text-xs"
            >
              <div className="font-semibold text-primary">{item.lang}</div>
              <p className="mt-0.5 leading-relaxed text-default-700">{item.text}</p>
            </div>
          ))}
        </div>
      </details>
    </section>
  )
}
