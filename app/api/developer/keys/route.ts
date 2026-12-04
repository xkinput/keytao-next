import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getSession } from '@/lib/auth'
import { apiKeyPrefix, generateApiKey, hashApiKey } from '@/lib/apiKeyAuth'
import { encryptApiKey } from '@/lib/apiKeySecrets'
import { verifyStepUpToken } from '@/lib/stepUp'

const MAX_KEYS_PER_USER = 5
const MAX_KEY_NAME_LENGTH = 60

export async function GET() {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: '未登录' }, { status: 401 })

  const keys = await prisma.apiKey.findMany({
    where: { userId: session.id },
    select: {
      id: true,
      name: true,
      keyPrefix: true,
      enabled: true,
      disabledReason: true,
      createdAt: true,
      lastUsedAt: true,
      requestCount: true,
    },
    orderBy: { createdAt: 'desc' },
  })

  return NextResponse.json({ keys })
}

export async function POST(request: NextRequest) {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: '未登录' }, { status: 401 })
  if (!await verifyStepUpToken(request.headers.get('x-step-up-token'), {
    id: session.id, tokenVersion: session.tv ?? 0,
  })) return NextResponse.json({ error: 'step_up_required' }, { status: 403 })

  const body = await request.json()
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  if (!name) return NextResponse.json({ error: '请填写 Key 名称' }, { status: 400 })
  if (name.length > MAX_KEY_NAME_LENGTH) return NextResponse.json({ error: 'Key 名称过长' }, { status: 400 })

  const count = await prisma.apiKey.count({ where: { userId: session.id } })
  if (count >= MAX_KEYS_PER_USER) {
    return NextResponse.json(
      { error: `每个用户最多创建 ${MAX_KEYS_PER_USER} 个 API Key` },
      { status: 400 }
    )
  }

  const plaintext = generateApiKey()
  const keyHash = hashApiKey(plaintext)
  const encryptedKey = encryptApiKey(plaintext, session.id, keyHash)
  if (!encryptedKey) return NextResponse.json({ error: 'API Key 加密服务未配置' }, { status: 503 })

  const key = await prisma.apiKey.create({
    data: {
      keyHash,
      keyPrefix: apiKeyPrefix(plaintext),
      encryptedKey,
      name,
      userId: session.id,
    },
    select: {
      id: true,
      name: true,
      keyPrefix: true,
      enabled: true,
      createdAt: true,
      lastUsedAt: true,
      requestCount: true,
    },
  })

  return NextResponse.json({ key: { ...key, plaintextKey: plaintext } }, {
    status: 201,
    headers: { 'Cache-Control': 'private, no-store' },
  })
}
