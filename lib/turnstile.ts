export interface TurnstileResult {
  ok: boolean
  error?: string
}

/**
 * Verifies a Cloudflare Turnstile token when TURNSTILE_SECRET_KEY is configured.
 * Acts as a no-op when the secret is not set so local and unconfigured environments continue working.
 */
export async function verifyTurnstileToken(token: unknown, remoteIp?: string): Promise<TurnstileResult> {
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim()
  if (!secret) return { ok: true }
  const responseToken = typeof token === 'string' ? token.trim() : ''
  if (!responseToken || responseToken.length > 2048) {
    return { ok: false, error: '请先完成人机安全验证' }
  }
  try {
    const body = new URLSearchParams({ secret, response: responseToken })
    if (remoteIp) body.set('remoteip', remoteIp)
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return { ok: false, error: '安全验证服务暂不可用，请稍后重试' }
    const data = await res.json() as { success?: boolean }
    return data.success === true ? { ok: true } : { ok: false, error: '人机安全验证未通过，请重试' }
  } catch {
    return { ok: false, error: '安全验证超时，请稍后重试' }
  }
}
