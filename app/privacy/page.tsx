import type { Metadata } from 'next'
import Link from 'next/link'

export const metadata: Metadata = {
  title: '隐私说明',
  description: 'KeyTao 账号数据存储、AI 请求范围与数据删除说明',
}

const storedItems = [
  {
    title: '账号资料',
    detail: '用户名、昵称、邮箱、加密后的密码哈希、平台绑定（QQ / Telegram）与订阅订单记录。',
  },
  {
    title: '输入法设置',
    detail: '方案选择与云端同步配置。',
  },
  {
    title: '自造词',
    detail: '你在个人词库中添加和编辑的词条。',
  },
  {
    title: '输入记忆词条',
    detail: '输入习惯与方案学习词条，压缩后在服务端加密保存，不会出现在日志、后台页面或 AI 请求中。',
  },
  {
    title: '自定义主题（含背景图）、自定义键盘与输入方案',
    detail: '保存在私有对象存储中，不放入公开 CDN。主动发布到资源市场的作品属于公开内容。',
  },
]

const aiItems = [
  {
    title: '不使用 AI 功能时',
    detail: '不会向 AI 服务商发送任何输入内容。',
  },
  {
    title: 'AI 联想与纠错',
    detail: '仅发送光标前的上文（最多 64 字）、当前输入编码与本地前 3 条候选，以及最多 5 条与当前上文相关的本地续写短语（每条最多 16 字）。',
  },
  {
    title: 'AI 润色与翻译',
    detail: '仅发送你主动提交的文本（最多 500 字）以及所选风格或目标语言。',
  },
  {
    title: '服务端记录',
    detail: 'KeyTao 服务端不保存 AI 请求原文或生成结果，仅统计每日调用次数、Token 数量和不含文本的采纳计数；短时防重复检测只在内存中保留 10 秒摘要哈希。',
  },
]

const deleteItems = [
  {
    title: '输入记忆词条',
    detail: (
      <>
        在
        <Link href="/profile" className="mx-1 text-primary hover:underline underline-offset-4">
          我的资料
        </Link>
        或客户端中点击「清空」，云端数据会立即移除，其他已登录设备在下次同步时也会同步清空。
      </>
    ),
  },
  {
    title: '自造词',
    detail: (
      <>
        在
        <Link href="/user-dictionary" className="mx-1 text-primary hover:underline underline-offset-4">
          个人词库
        </Link>
        或客户端中逐条删除。
      </>
    ),
  },
  {
    title: '自定义主题、自定义键盘与输入方案',
    detail: '在客户端对应的云端管理页中删除，存储文件会一并移除。',
  },
  {
    title: '删除账号',
    detail: (
      <>
        请通过
        <Link href="/ai" className="mx-1 text-primary hover:underline underline-offset-4">
          KeyTao AI
        </Link>
        页底部的客服方式联系我们处理。
      </>
    ),
  },
]

export default function PrivacyPage() {
  return (
    <main className="min-h-dvh py-8 md:py-10">
      <div className="app-container max-w-4xl space-y-6">
        <header className="border-b border-default-200/70 pb-5">
          <p className="page-kicker">数据与隐私</p>
          <h1 className="page-title">隐私说明</h1>
          <p className="mt-2 text-sm leading-relaxed text-default-600">
            说明账号在云端保存哪些数据、使用 AI 时发送什么内容，以及如何删除它们。
          </p>
        </header>

        <section className="surface-panel rounded-2xl p-5 sm:p-6">
          <h2 className="text-base font-bold text-foreground">账号保存的数据</h2>
          <dl className="mt-4 divide-y divide-default-200/70">
            {storedItems.map(item => (
              <div key={item.title} className="grid gap-1 py-3 first:pt-0 last:pb-0 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-4">
                <dt className="text-sm font-medium text-foreground">{item.title}</dt>
                <dd className="text-sm leading-relaxed text-default-600">{item.detail}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="surface-panel rounded-2xl p-5 sm:p-6">
          <h2 className="text-base font-bold text-foreground">使用 AI 功能时发送的内容</h2>
          <dl className="mt-4 divide-y divide-default-200/70">
            {aiItems.map(item => (
              <div key={item.title} className="grid gap-1 py-3 first:pt-0 last:pb-0 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-4">
                <dt className="text-sm font-medium text-foreground">{item.title}</dt>
                <dd className="text-sm leading-relaxed text-default-600">{item.detail}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="surface-panel rounded-2xl p-5 sm:p-6">
          <h2 className="text-base font-bold text-foreground">不会记录的内容</h2>
          <p className="mt-3 text-sm leading-relaxed text-default-600">
            密码输入框以及系统标记为隐私的输入框内容不会被记录到输入记忆，也不会触发 AI 联想（以系统告知的输入框属性为准）。
          </p>
        </section>

        <section className="surface-panel rounded-2xl p-5 sm:p-6">
          <h2 className="text-base font-bold text-foreground">如何删除</h2>
          <dl className="mt-4 divide-y divide-default-200/70">
            {deleteItems.map(item => (
              <div key={item.title} className="grid gap-1 py-3 first:pt-0 last:pb-0 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-4">
                <dt className="text-sm font-medium text-foreground">{item.title}</dt>
                <dd className="text-sm leading-relaxed text-default-600">{item.detail}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </main>
  )
}
