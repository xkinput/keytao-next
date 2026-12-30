export interface BotReleaseNotifyPayload {
  tagName: string
  previousTag?: string | null
  releaseUrl?: string | null
  message?: string | null
  commits?: string[]
  contributors?: string[]
  operator?: string | null
  source?: 'manual_tag' | 'auto_sync'
}

export interface BotReleaseNotifyResult {
  sent: boolean
  status: 'sent' | 'skipped' | 'failed'
  sentGroups?: string[]
  failedGroups?: string[]
  reason?: string
}

const NOTIFY_TIMEOUT_MS = 8_000

export async function notifyBotRelease(
  payload: BotReleaseNotifyPayload,
  fetchImpl: typeof fetch = fetch
): Promise<BotReleaseNotifyResult> {
  const apiKey = (process.env.BOT_API_KEY || '').trim()
  if (!apiKey) {
    return {
      sent: false,
      status: 'skipped',
      reason: '未配置 BOT_API_KEY',
    }
  }

  const baseUrl = (process.env.BOT_API_URL || 'http://localhost:8080').replace(/\/+$/, '')
  const body = {
    tagName: payload.tagName,
    ...(payload.previousTag ? { previousTag: payload.previousTag } : {}),
    ...(payload.releaseUrl ? { releaseUrl: payload.releaseUrl } : {}),
    ...(payload.message ? { message: payload.message } : {}),
    ...(payload.commits && payload.commits.length > 0 ? { commits: payload.commits } : {}),
    ...(payload.contributors && payload.contributors.length > 0
      ? { contributors: payload.contributors }
      : {}),
    ...(payload.operator ? { operator: payload.operator } : {}),
    source: payload.source ?? 'manual_tag',
  }

  const signal = AbortSignal.timeout(NOTIFY_TIMEOUT_MS)
  try {
    const response = await fetchImpl(`${baseUrl}/api/keytao/releases/notify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal,
    })

    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null
    if (response.ok && data?.success === true) {
      return {
        sent: true,
        status: 'sent',
        sentGroups: Array.isArray(data.sent) ? data.sent.map(String) : [],
        failedGroups: Array.isArray(data.failed) ? data.failed.map(String) : [],
      }
    }

    if (response.ok && data?.skipped === true) {
      return {
        sent: false,
        status: 'skipped',
        reason: typeof data.reason === 'string' && data.reason ? data.reason : '机器人未配置通知群',
      }
    }

    const detail =
      (typeof data?.detail === 'string' && data.detail) ||
      (typeof data?.reason === 'string' && data.reason) ||
      (typeof data?.error === 'string' && data.error) ||
      `HTTP ${response.status}`
    return {
      sent: false,
      status: 'failed',
      reason: detail,
    }
  } catch (error) {
    if (signal.aborted) {
      return {
        sent: false,
        status: 'failed',
        reason: '通知机器人超时',
      }
    }
    return {
      sent: false,
      status: 'failed',
      reason: error instanceof Error ? error.message : '无法连接机器人服务',
    }
  }
}
