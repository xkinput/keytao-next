import { AuthInfrastructureError, getSession } from '@/lib/auth'
import { InvalidJsonBodyError, readLimitedJson, RequestBodyTooLargeError } from '@/lib/limitedJsonBody'
import { BillingError, record } from './billingProviders'

export function billingJson(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store, private' } })
}

export async function billingResponse(action: () => Promise<Response>) {
  try {
    return await action()
  } catch (error) {
    if (error instanceof BillingError || error instanceof RequestBodyTooLargeError || error instanceof InvalidJsonBodyError) {
      return billingJson({ error: error.message }, error.status)
    }
    if (error instanceof AuthInfrastructureError) return billingJson({ error: '认证服务暂不可用' }, 503)
    return billingJson({ error: '服务暂不可用' }, 500)
  }
}

export async function billingUser(request: Request) {
  if (request.headers.get('sec-fetch-site') === 'cross-site') throw new BillingError('禁止跨站请求', 403)
  const session = await getSession()
  if (!session) throw new BillingError('未登录', 401)
  return session.id
}

export async function billingBody(request: Request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new BillingError('仅支持 application/json 请求', 415)
  }
  try { return record(await readLimitedJson(request, 32 * 1024)) }
  catch (error) {
    if (error instanceof RequestBodyTooLargeError) throw error
    throw new BillingError('请求格式无效')
  }
}
