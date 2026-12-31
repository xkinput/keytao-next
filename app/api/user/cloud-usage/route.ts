import { prisma } from '@/lib/prisma'
import { getUserCloudLimits } from '@/lib/cloudLimits'
import {
  inputMemoryError,
  inputMemorySession,
  noStoreJson,
} from '@/lib/inputMemoryHttp'

export async function GET() {
  try {
    const { session, response } = await inputMemorySession('cloud-usage')
    if (response) return response

    const [{ tier, limits }, distinctRows] = await Promise.all([
      getUserCloudLimits(session.id),
      prisma.schemePackage.findMany({
        where: { userId: session.id, status: 'READY' },
        select: { kind: true, schemeKey: true },
        distinct: ['kind', 'schemeKey'],
      }),
    ])

    let themesUsed = 0
    let keyboardsUsed = 0
    let schemesUsed = 0
    for (const row of distinctRows) {
      if (row.kind === 'theme') themesUsed += 1
      else if (row.kind === 'keyboard') keyboardsUsed += 1
      else schemesUsed += 1
    }

    return noStoreJson({
      tier,
      themes: { used: themesUsed, limit: limits.themes },
      keyboards: { used: keyboardsUsed, limit: limits.keyboards },
      schemes: { used: schemesUsed, limit: limits.schemes },
    })
  } catch (error) {
    return inputMemoryError(error, 500, '获取云同步用量失败，请稍后重试')
  }
}
