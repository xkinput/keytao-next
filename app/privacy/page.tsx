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
    detail: '正在用的方案、主题和键盘，以及你的输入偏好。',
  },
  {
    title: '自造词',
    detail: '你在个人词库中添加和编辑的词条。',
  },
  {
    title: '输入记忆词条',
    detail: '你打过的词，以及哪些词常跟在一起。加密保存，不写进日志，后台页面也不显示。',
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
    detail: '光标前的文字（最多 64 字）、正在输入的编码和已选的字、本地候选（最多 5 个），以及和上文有关的输入记忆（最多 5 条，每条 16 字以内）。',
  },
  {
    title: 'AI 润色与翻译',
    detail: '仅发送你主动提交的文本（最多 500 字）以及所选风格或目标语言。',
  },
  {
    title: '服务端记录',
    detail: '不保存你发送的文字，也不保存 AI 的回答。每天只记调用次数、用量，以及上屏和采用的次数，附带所用系统和 App 版本。为了防滥用，IP 在内存里最多留 5 分钟，数据库里只留它的摘要，约两天后清除。',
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
    detail: '在应用的「账号与同步」里关闭同步或删除，云端文件随后清除。',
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
            密码框，以及应用标明为隐私的输入框：这里打的字不进输入记忆，也不发给 AI。Mac、Linux 和 iPhone 不会告诉输入法哪个是浏览器的无痕窗口，所以那里和普通窗口一样。
          </p>
        </section>

        <section className="surface-panel rounded-2xl p-5 sm:p-6">
          <h2 className="text-base font-bold text-foreground">网站访问统计</h2>
          <p className="mt-3 text-sm leading-relaxed text-default-600">
            统计页面访问次数和每日访客数时不保存也不记录 IP 地址，仅用按天更换密钥的单向摘要区分当天访客，次日汇总成人数后即删除。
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
