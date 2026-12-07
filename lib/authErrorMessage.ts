export const AUTH_SERVICE_UNAVAILABLE_MESSAGE = '服务暂时不可用，请稍后重试'
export const AUTH_INTERNAL_ERROR_MESSAGE = '服务内部异常，请稍后重试'
export const AUTH_NETWORK_ERROR_MESSAGE = '网络连接异常，请稍后重试'

interface ApiErrorLike {
  info?: { error?: unknown } | null
  status?: unknown
}

export function formatAuthErrorMessage(err: unknown, fallbackMessage: string): string {
  const error = (err && typeof err === 'object' ? err : null) as ApiErrorLike | null
  const status = typeof error?.status === 'number' && Number.isFinite(error.status)
    ? error.status
    : undefined
  const backendMessage = typeof error?.info?.error === 'string' ? error.info.error.trim() : ''

  if (status === undefined) {
    return AUTH_NETWORK_ERROR_MESSAGE
  }

  if (status >= 500) {
    if (backendMessage && backendMessage !== fallbackMessage) {
      return backendMessage
    }
    return AUTH_SERVICE_UNAVAILABLE_MESSAGE
  }

  return backendMessage || fallbackMessage
}
