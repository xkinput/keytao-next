import { NextResponse } from 'next/server'
import { buildLinuxInstallMarkdown } from '@/lib/linuxInstall'

export async function GET() {
  const markdown = buildLinuxInstallMarkdown()
  return new NextResponse(markdown, {
    status: 200,
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  })
}
