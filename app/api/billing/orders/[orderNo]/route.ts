import { billingBody, billingJson, billingResponse, billingUser } from '@/lib/services/billingHttp'
import { BillingError, submitPayerNote, text, userOrder } from '@/lib/services/billingProviders'

type Context = { params: Promise<{ orderNo: string }> }

export async function GET(request: Request, { params }: Context) {
  return billingResponse(async () => billingJson(await userOrder(await billingUser(request), (await params).orderNo)))
}

export async function PATCH(request: Request, { params }: Context) {
  return billingResponse(async () => {
    const userId = await billingUser(request)
    const note = text((await billingBody(request)).payerNote).trim()
    if (!note || note.length > 200) throw new BillingError('付款备注长度需为 1 到 200 字')
    await submitPayerNote(userId, (await params).orderNo, note)
    return billingJson({ ok: true })
  })
}
