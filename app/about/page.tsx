'use client'

import { Button } from '@/lib/heroui-compat'
import {
  IconExternalLink,
  IconBook,
  IconRobotFace,
  IconUsers,
  IconDatabase,
  IconPencil,
  IconGitPullRequest,
  IconMessage2,
  IconSparkles,
  IconBrandGithubFilled,
} from '@tabler/icons-react'
import Image from 'next/image'
import Link from 'next/link'
import { useKeytaoIntroStore } from '@/lib/store/keytaoIntro'
import { KEYTAO_QQ_GROUP_URL } from '@/lib/constants/community'

const links = [
  {
    icon: IconBrandGithubFilled,
    label: 'KeyTao 键道词库',
    sub: 'xkinput / KeyTao',
    href: 'https://github.com/xkinput/KeyTao',
    color: 'text-default-700',
    bg: 'bg-default-100',
  },
  {
    icon: IconBrandGithubFilled,
    label: '本站源码',
    sub: 'xkinput / keytao-next',
    href: 'https://github.com/xkinput/keytao-next',
    color: 'text-default-700',
    bg: 'bg-default-100',
  },
  {
    icon: IconRobotFace,
    label: '键道 QQ 机器人',
    sub: 'xkinput / keytao-bot',
    href: 'https://github.com/xkinput/keytao-bot',
    color: 'text-blue-600 dark:text-blue-400',
    bg: 'bg-blue-50 dark:bg-blue-900/20',
  },
  {
    icon: IconUsers,
    label: 'xkinput 开源组织',
    sub: 'github.com/xkinput',
    href: 'https://github.com/xkinput',
    color: 'text-purple-600 dark:text-purple-400',
    bg: 'bg-purple-50 dark:bg-purple-900/20',
  },
  {
    icon: IconBook,
    label: '键道使用文档',
    sub: 'keytao-docs.rea.ink',
    href: 'https://keytao-docs.rea.ink/',
    color: 'text-green-600 dark:text-green-400',
    bg: 'bg-green-50 dark:bg-green-900/20',
  },
  {
    icon: IconMessage2,
    label: '加入键道 QQ 群',
    sub: 'qm.qq.com/q/uNFITZVL4A',
    href: KEYTAO_QQ_GROUP_URL,
    color: 'text-cyan-600 dark:text-cyan-400',
    bg: 'bg-cyan-50 dark:bg-cyan-900/20',
  },
]

const features = [
  {
    icon: IconPencil,
    title: '提交新词',
    desc: '任何用户均可在线提交想加入词库的词条，审核通过后同步至官方词库。',
  },
  {
    icon: IconMessage2,
    title: '词条讨论',
    desc: '通过 Issues 对已有词条发起讨论，报告错误编码或提出改进意见。',
  },
  {
    icon: IconGitPullRequest,
    title: '修改提议',
    desc: '通过 Pull Requests 对词条内容提出修改，由维护者审核合并。',
  },
  {
    icon: IconDatabase,
    title: '词库管理',
    desc: '浏览完整词库、搜索词条、查看编码，支持管理员批量审核与 GitHub 同步。',
  },
]

export default function AboutPage() {
  const openIntroModal = useKeytaoIntroStore((state) => state.openIntroModal)

  return (
    <main className="min-h-dvh py-8 md:py-10">
      <div className="app-container max-w-5xl space-y-8">
        {/* Hero Header */}
        <header className="flex flex-col gap-5 border-b border-default-200/70 pb-6 md:flex-row md:items-center md:justify-between">
          <div className="flex items-start gap-4">
            <Image
              src="/logo.png"
              alt="KeyTao Logo"
              width={64}
              height={64}
              className="shrink-0 rounded-2xl border border-default-200/80 shadow-sm"
            />
            <div>
              <p className="page-kicker">XKINPUT 开源项目</p>
              <h1 className="page-title">KeyTao 星空键道</h1>
              <p className="mt-2 max-w-xl text-sm leading-relaxed text-default-600">
                面向中文用户的高效形音输入方案与社区词库协作平台。所有词库、客户端与工具均开源免费，变更审核后自动同步至官方仓库。
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              color="primary"
              size="sm"
              startContent={<IconSparkles aria-hidden="true" className="h-4 w-4" />}
              onPress={openIntroModal}
            >
              键道介绍弹窗
            </Button>
            <Button
              as={Link}
              href="/"
              size="sm"
              variant="bordered"
            >
              开始提词
            </Button>
            <Button
              as={Link}
              href="https://keytao-docs.rea.ink/"
              target="_blank"
              rel="noopener noreferrer"
              size="sm"
              variant="flat"
              startContent={<IconBook aria-hidden="true" className="h-4 w-4" />}
            >
              使用文档
            </Button>
          </div>
        </header>

        {/* 2-Column Editorial Layout */}
        <div className="grid grid-cols-1 items-start gap-7 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,0.9fr)]">
          {/* Left Column: About & Features */}
          <div className="space-y-6">
            <section className="surface-panel flex flex-col gap-3.5 rounded-2xl p-5 sm:p-6">
              <h2 className="text-base font-bold text-foreground">什么是键道？</h2>
              <p className="text-sm leading-relaxed text-default-600">
                <strong className="text-foreground">星空键道6</strong>（KeyTao）是一种将「形码」与「音码」融合的汉字输入方案，
                以极少的键位记忆量实现极高的单字覆盖与词语连打效率。
                方案本体、词库、跨平台输入法客户端与社区机器人均以开源协议发布，任何人可免费使用和贡献。
              </p>
              <p className="text-sm leading-relaxed text-default-600">
                词库是键道输入体验的核心。本站提供结构化的协作流程：
                用户提词 → 社区讨论 → 管理员审核 → 自动推送至 GitHub 词库仓库，
                保证词库持续扩充且质量可控。
              </p>
            </section>

            <section className="space-y-3">
              <h2 className="text-base font-bold text-foreground">本站功能</h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {features.map(f => {
                  const Icon = f.icon
                  return (
                    <div key={f.title} className="surface-panel flex gap-3 rounded-2xl p-4">
                      <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/12 text-primary">
                        <Icon aria-hidden="true" className="h-4 w-4" />
                      </div>
                      <div>
                        <p className="text-sm font-semibold text-foreground">{f.title}</p>
                        <p className="mt-1 text-xs leading-relaxed text-default-500">{f.desc}</p>
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          </div>

          {/* Right Column: Community & Repository Links */}
          <aside className="space-y-4">
            <section className="surface-panel space-y-3 rounded-2xl p-5">
              <h2 className="text-base font-bold text-foreground">生态与社区链接</h2>
              <div className="flex flex-col gap-2">
                {links.map(l => {
                  const Icon = l.icon
                  return (
                    <Link
                      key={l.href}
                      href={l.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="group flex items-center justify-between rounded-xl border border-default-200/80 bg-background/70 px-3.5 py-2.5 transition-colors hover:border-primary/40 hover:bg-content2/60"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${l.bg}`}>
                          <Icon
                            className={`h-4 w-4 ${l.color}`}
                            title={Icon === IconBrandGithubFilled ? 'GitHub' : undefined}
                            aria-hidden={Icon === IconBrandGithubFilled ? undefined : true}
                          />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-foreground">{l.label}</p>
                          <p className="truncate text-xs text-default-400">{l.sub}</p>
                        </div>
                      </div>
                      <IconExternalLink aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-default-300 transition-colors group-hover:text-primary" />
                    </Link>
                  )
                })}
              </div>
            </section>
          </aside>
        </div>
      </div>
    </main>
  )
}
