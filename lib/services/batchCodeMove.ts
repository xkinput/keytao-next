import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Prisma, PullRequest } from '@prisma/client'
import { parseMiaomiaoReviewRemark } from './miaomiaoReviewRemark'
import { createPhraseTargetFingerprint, PHRASE_TARGET_SNAPSHOT_SELECT } from './phraseTargetBinding'

export function hasManualReviewFlag(item: { needsManualReview?: boolean; remark?: string | null }): boolean {
  // Match the compatibility markers in the Bot's review_flags.py.
  return Boolean(item.needsManualReview || /自动审核[：:](?:该词(?:暂未完成预审|需(?:要)?管理员审核)|预计需(?:要)?管理员审核|需管理员审核)/.test(item.remark ?? ''))
}

type MoveItem = {
  action: string
  word: string | null
  code: string | null
  type?: string | null
  oldWord?: string | null
  appliedAt?: Date | null
}

export function findBatchCodeMoves<T extends MoveItem>(items: readonly T[]) {
  const groups = new Map<string, { creates: T[]; deletes: T[] }>()
  for (const item of items) {
    if (item.appliedAt || (item.action !== 'Delete' && (item.action !== 'Create' || item.oldWord))) continue
    const key = JSON.stringify([item.word?.trim(), item.type || 'Phrase'])
    const group = groups.get(key) ?? { creates: [], deletes: [] }
    groups.set(key, group)
    if (item.action === 'Delete') group.deletes.push(item)
    else group.creates.push(item)
  }
  return [...groups.values()].flatMap(({ creates, deletes }) => {
    if (creates.length !== 1 || deletes.length !== 1) return []
    const [source] = deletes
    const [destination] = creates
    const from = source.code?.trim().toLowerCase() ?? ''
    const to = destination.code?.trim().toLowerCase() ?? ''
    return source.word?.trim() && from !== to && /^[a-z]{1,12}$/.test(from) && /^[a-z]{1,12}$/.test(to)
      ? [{ source, destination }] : []
  })
}

type ReviewRow = Pick<PullRequest, 'id' | 'action' | 'word' | 'oldWord' | 'code' | 'type' | 'weight' | 'targetFingerprint'>

export function moveReviewSignature(row: ReviewRow, generatedAt: string): string | undefined {
  const secret = process.env.BOT_IDENTITY_SECRET
  if (!secret) return undefined
  return createHmac('sha256', secret).update(JSON.stringify([
    'keytao-move-review-pass-v1', row.id, row.action, row.word, row.oldWord,
    row.code, row.type, row.weight, row.targetFingerprint, generatedAt,
  ])).digest('hex')
}

export function hasSignedMoveReview(row: ReviewRow & { remark: string | null }): boolean {
  const { review } = parseMiaomiaoReviewRemark(row.remark)
  if (review?.status !== '通过' || !review.generatedAt || !/^[a-f0-9]{64}$/.test(review.moveReviewSignature ?? '')) return false
  const expected = moveReviewSignature(row, review.generatedAt)
  return Boolean(expected && timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(review.moveReviewSignature!, 'hex')))
}

type MoveRow = ReviewRow & Pick<PullRequest,
  'remark' | 'needsManualReview' | 'hasConflict' | 'conflictReason' | 'targetPhraseId' | 'appliedAt'>

export async function findVerifiedMoveIds(
  client: Pick<Prisma.TransactionClient, 'phrase'>,
  items: readonly MoveRow[],
  eligibleIds: ReadonlySet<number>,
  conflictIds: ReadonlySet<number> = new Set(),
): Promise<Set<number>> {
  const eligiblePairs = findBatchCodeMoves(items).filter(({ source, destination }) =>
    [source, destination].every(row => eligibleIds.has(row.id) && !row.hasConflict &&
      !row.conflictReason && !conflictIds.has(row.id)))
  const pairs = eligiblePairs.filter(({ source, destination }) =>
    // The Bot's existing-word pronunciation audit is currently Phrase-only.
    source.type === 'Phrase' && destination.type === 'Phrase' &&
    [source, destination].some(hasManualReviewFlag) &&
    [source, destination].every(hasSignedMoveReview) &&
    source.targetPhraseId && source.targetFingerprint)
  if (!pairs.length) return new Set()

  const targets = await client.phrase.findMany({
    where: { OR: [
      { id: { in: pairs.map(({ source }) => source.targetPhraseId!) } },
      { type: 'Phrase', code: { in: pairs.map(({ destination }) => destination.code!) } },
    ] },
    select: PHRASE_TARGET_SNAPSHOT_SELECT,
  })
  const byId = new Map(targets.map(target => [target.id, target]))
  const movingSources = new Map(eligiblePairs.map(({ source }) => [source.targetPhraseId, source]))
  return new Set(pairs.flatMap(({ source, destination }) => {
    const target = byId.get(source.targetPhraseId!)
    const blockedDestination = targets.some(occupant => {
      if (occupant.code !== destination.code || occupant.type !== destination.type) return false
      if (occupant.word === destination.word) return true
      if (destination.code!.length >= 6) return false
      const moving = movingSources.get(occupant.id)
      return !moving || moving.word !== occupant.word || moving.code !== occupant.code ||
        moving.type !== occupant.type || moving.targetFingerprint !== createPhraseTargetFingerprint(occupant)
    })
    return target && target.status === 'Finish' && target.word === source.word && target.code === source.code &&
      target.type === source.type && createPhraseTargetFingerprint(target) === source.targetFingerprint && !blockedDestination
      ? [source.id, destination.id] : []
  }))
}
