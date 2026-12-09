import type { Prisma, PullRequest } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { getPhraseWeightValidationError, type PhraseType } from '@/lib/constants/phraseTypes'
import { validatePhraseInput } from '@/lib/validation/phraseInput'
import { checkBatchConflictsWithWeight, type BatchConflictResult, type BatchPRItem } from './batchConflictService'
import { BatchContentLockedError } from './batchContentGuard'
import { buildDependencies } from './batchDependencyService'
import { ItemReviewError } from './batchItemReview'
import { mergeMiaomiaoReviewRemark } from './batchBotReviewService'
import { candidateSeriesForTarget } from './batchSkippedCodeWarnings'
import {
  adjustCrossTypeCodeOccupancyCount, buildCrossTypeCodeOccupancyCounts, isCodeOccupiedAcrossTypes, normalizeCrossTypeCode,
} from './codeOccupancy'
import { encodePhrase } from './keytaoEncoder'
import { stripMiaomiaoReviewRemark } from './miaomiaoReviewRemark'
import { PhraseTargetBindingError, resolvePhraseTargetBinding } from './phraseTargetBinding'
import { resetVotesForProposalEdit } from './pullRequestVotes'
import { assignChainCodes, type ChainCandidate } from './reviewChainCodes'
import { adjustmentLine } from '@/lib/batchDescription'

type StoredRow = Pick<PullRequest, 'id' | 'action' | 'code' | 'appliedAt'>

/** The row's own candidate series, picked by its stored code; only that code when the word cannot be encoded. */
async function ownSeries(word: string, storedCode: string): Promise<string[]> {
  try {
    const encoding = await encodePhrase(word)
    const own = candidateSeriesForTarget(storedCode, [encoding.codes, ...encoding.flyKeyVariants.map(variant => variant.codes)])
    return own.length ? own : [storedCode]
  } catch {
    return [storedCode]
  }
}

async function liveCounts(db: Pick<Prisma.TransactionClient, 'phrase'>, codes: string[]) {
  return buildCrossTypeCodeOccupancyCounts(await db.phrase.findMany({
    where: { code: { in: [...new Set(codes.map(normalizeCrossTypeCode))] } },
    select: { code: true },
  }))
}

/** A drag may only reorder unapplied new words that have a code. */
function chainRow(byId: ReadonlyMap<number, StoredRow>, id: number) {
  const row = byId.get(id)
  if (!row || row.appliedAt || row.action !== 'Create' || !row.code) {
    throw new ItemReviewError(`#${id} 不是本批次未应用的新增词条，不能调整顺序`, 400)
  }
  return row.code
}

/**
 * Plan one chain against the stored batch: other unapplied new words hold their
 * stored codes and unapplied deletes free theirs. The page's code-plan request
 * and the save re-check both come through here, so they agree.
 */
function planChain(chain: ChainCandidate[], batchRows: readonly StoredRow[], live: ReadonlyMap<string, number>) {
  const counts = new Map(live)
  const ids = new Set(chain.map(row => row.id))
  for (const row of batchRows) {
    if (ids.has(row.id) || !row.code || row.appliedAt) continue
    if (row.action === 'Create') adjustCrossTypeCodeOccupancyCount(counts, row.code, 1)
    if (row.action === 'Delete') adjustCrossTypeCodeOccupancyCount(counts, row.code, -1)
  }
  return assignChainCodes(chain, code => isCodeOccupiedAcrossTypes(counts, code))
}

export interface AdminChainPlanRow {
  id: number
  word: string
}

/** Codes for one dragged chain in its new order; null where the row has no free code. Read-only. */
export async function planAdminChainCodes(batchId: string, rows: AdminChainPlanRow[]) {
  const batchRows = await prisma.pullRequest.findMany({
    where: { batchId },
    select: { id: true, action: true, code: true, appliedAt: true },
  })
  const byId = new Map(batchRows.map(row => [row.id, row]))
  const stored = rows.map(row => chainRow(byId, row.id))
  const chain = await Promise.all(rows.map(async (row, index) => ({ id: row.id, series: await ownSeries(row.word, stored[index]) })))
  const codes = planChain(chain, batchRows, await liveCounts(prisma, chain.flatMap(row => row.series)))
  return rows.map(row => ({ id: row.id, code: codes.get(row.id) ?? null }))
}

export interface AdminItemEdit {
  id: number
  word: string
  oldWord: string | null
  code: string
  type: PhraseType | null
  /** Undefined keeps the stored weight (the review page shows calculated weights for auto rows). */
  weight?: number | null
  /** User remark without review blocks; undefined keeps the stored remark. */
  remark?: string | null
  /** The admin typed this code: it skips the drag plan but must still be free. */
  manualCode?: boolean
}

export class AdminBatchEditConflictError extends ItemReviewError {
  constructor(readonly conflicts: { id: number; impact?: string }[]) {
    super(`修改后有 ${conflicts.length} 条词条出现新的编码冲突`, 400)
  }
}

const FIELD_LABELS = { code: '', word: '词', oldWord: '旧词', type: '类型', weight: '权重' } as const
type ProposalFields = Pick<PullRequest, keyof typeof FIELD_LABELS>

function toConflictItem(row: Pick<PullRequest, 'id' | 'action' | 'word' | 'oldWord' | 'code' | 'weight' | 'type'>): BatchPRItem {
  return {
    id: String(row.id),
    action: row.action,
    word: row.word!,
    oldWord: row.oldWord || undefined,
    code: row.code!,
    weight: row.weight || undefined,
    type: (row.type || 'Phrase') as PhraseType,
  }
}

const isUnresolved = (result: BatchConflictResult) => result.conflict.hasConflict &&
  !result.conflict.suggestions?.some(suggestion => suggestion.action === 'Resolved')

const beijingTime = (date: Date) =>
  date.toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai', hour12: false }).slice(0, 16)

/**
 * Apply an admin's staged row edits to a submitted batch in one transaction and
 * append who changed what to the batch description. Review decisions stay as they were.
 * Codes are re-checked here, never taken on trust from the page.
 */
export async function saveAdminBatchEdits(input: {
  batchId: string
  editorName: string
  expectedContentVersion: number
  edits: AdminItemEdit[]
  /** Each dragged chain's row ids in their new order. */
  chains?: number[][]
  now?: Date
}) {
  const { batchId, editorName, expectedContentVersion, edits, now = new Date() } = input
  const batch = await prisma.batch.findUnique({ where: { id: batchId }, select: { status: true, contentVersion: true } })
  if (!batch) throw new ItemReviewError('批次不存在', 404)
  if (batch.status !== 'Submitted') throw new ItemReviewError('只能修改待审核批次中的词条', 409)
  if (batch.contentVersion !== expectedContentVersion) throw new BatchContentLockedError()

  const rows = await prisma.pullRequest.findMany({ where: { batchId }, orderBy: [{ createAt: 'asc' }, { id: 'asc' }] })
  const byId = new Map(rows.map(row => [row.id, row]))
  const changes = new Map<number, { data: ProposalFields; remark?: string | null; summary: string }>()
  for (const edit of edits) {
    const row = byId.get(edit.id)
    if (!row) throw new ItemReviewError(`#${edit.id} 不属于此批次`, 404)
    if (row.appliedAt) throw new ItemReviewError(`#${edit.id} 已应用，不能修改`, 409)
    const data: ProposalFields = {
      word: edit.word, oldWord: row.action === 'Change' ? edit.oldWord : null,
      code: edit.code, type: edit.type, weight: edit.weight === undefined ? row.weight : edit.weight,
    }
    const error = validatePhraseInput({ ...data, remark: edit.remark, action: row.action }) ||
      (data.weight !== null && (data.weight !== row.weight || data.type !== row.type)
        ? getPhraseWeightValidationError(data.weight, data.type ?? 'Phrase') : null)
    if (error) throw new ItemReviewError(`#${edit.id} ${error}`, 400)

    const remarkChanged = edit.remark !== undefined && (edit.remark || '') !== stripMiaomiaoReviewRemark(row.remark)
    const diffs = (Object.keys(FIELD_LABELS) as (keyof ProposalFields)[])
      .filter(key => (data[key] ?? null) !== (row[key] ?? null))
      .map(key => `${FIELD_LABELS[key] && `${FIELD_LABELS[key]} `}${row[key] ?? '自动'}→${data[key] ?? '自动'}`)
    if (remarkChanged) diffs.push('备注已修改')
    if (diffs.length) {
      changes.set(row.id, {
        data, remark: remarkChanged ? edit.remark || null : undefined,
        summary: `${row.word || row.oldWord || `#${row.id}`} ${diffs.join(' ')}`,
      })
    }
  }
  if (!changes.size) throw new ItemReviewError('没有需要保存的修改', 400)

  const bindings = new Map<number, Awaited<ReturnType<typeof resolvePhraseTargetBinding>>>()
  for (const [id, { data }] of changes) {
    const row = byId.get(id)!
    try {
      bindings.set(id, await resolvePhraseTargetBinding(prisma.phrase, { ...data, action: row.action, word: data.word!, code: data.code!, phraseId: row.phraseId }))
    } catch (error) {
      if (error instanceof PhraseTargetBindingError) throw new ItemReviewError(`#${id} 找不到要修改或删除的词条`, 400)
      throw error
    }
  }

  const merged = rows.map(row => changes.has(row.id) ? { ...row, ...changes.get(row.id)!.data } : row)
  const mergedById = new Map(merged.map(row => [row.id, row]))
  const orders = input.chains ?? []
  orders.flat().forEach(id => chainRow(byId, id))
  const chains = await Promise.all(orders.map(order => Promise.all(order.map(async id =>
    ({ id, series: await ownSeries(mergedById.get(id)!.word ?? '', byId.get(id)!.code!) })))))
  const manual = new Set(edits.filter(edit => edit.manualCode).map(edit => edit.id))
  // New words this save moves to another code; each must land on a free one.
  const placed = [...changes.keys()].filter(id => byId.get(id)!.action === 'Create' &&
    normalizeCrossTypeCode(mergedById.get(id)!.code ?? '') !== normalizeCrossTypeCode(byId.get(id)!.code ?? ''))

  // Same conflict rule as submit; only conflicts the edit introduces block the save.
  const before = rows.filter(row => row.word && row.code)
  const after = merged.filter(row => row.word && row.code)
  const [beforeResults, afterResults] = await Promise.all([
    checkBatchConflictsWithWeight(before.map(toConflictItem)),
    checkBatchConflictsWithWeight(after.map(toConflictItem)),
  ])
  const existing = new Set(beforeResults.filter(isUnresolved).map(result => result.id))
  const introduced = afterResults.filter(result => isUnresolved(result) && !existing.has(result.id) &&
    !byId.get(Number(result.id))?.appliedAt)
  if (introduced.length) {
    throw new AdminBatchEditConflictError(introduced.map(result => ({ id: Number(result.id), impact: result.conflict.impact })))
  }
  const conflictById = new Map(afterResults.map(result => [Number(result.id), result.conflict]))

  return prisma.$transaction(async tx => {
    const claimed = await tx.batch.updateMany({
      where: { id: batchId, status: 'Submitted', contentVersion: expectedContentVersion },
      data: { contentVersion: { increment: 1 } },
    })
    if (claimed.count !== 1) throw new BatchContentLockedError()

    // Read live codes after the claim, so a batch that went live during the checks above is seen.
    const live = await liveCounts(tx, [...chains.flat().flatMap(row => row.series), ...placed.map(id => mergedById.get(id)!.code!)])
    for (const chain of chains) {
      const planned = planChain(chain, rows, live)
      for (const { id } of chain) {
        if (manual.has(id)) continue
        const code = planned.get(id)
        if (!code) throw new ItemReviewError(`#${id} 无可用编码，请手动填写编码`, 400)
        if (normalizeCrossTypeCode(mergedById.get(id)!.code!) !== normalizeCrossTypeCode(code)) {
          throw new ItemReviewError(`#${id} 的编码与按当前顺序重新计算的结果（${code}）不一致，请重新调整该组顺序或手动填写编码`, 400)
        }
      }
    }
    const pending = merged.filter(row => !row.appliedAt && row.code)
    for (const id of placed) {
      const code = normalizeCrossTypeCode(mergedById.get(id)!.code!)
      const sameCode = pending.filter(row => row.id !== id && normalizeCrossTypeCode(row.code!) === code)
      const twin = sameCode.find(row => row.action === 'Create')
      if (twin) throw new ItemReviewError(`#${id} 与本批 #${twin.id} 编码重复（${code}）`, 400)
      if ((live.get(code) ?? 0) > sameCode.filter(row => row.action === 'Delete').length) {
        throw new ItemReviewError(`#${id} 的编码 ${code} 已被线上词条占用`, 400)
      }
    }

    // The claim above holds the batch row lock, so this read-append cannot race another writer.
    const { description } = await tx.batch.findUniqueOrThrow({ where: { id: batchId }, select: { description: true } })
    const line = adjustmentLine(editorName, beijingTime(now), [...changes.values()].map(change => change.summary).join('；'))
    await tx.batch.update({ where: { id: batchId }, data: { description: description ? `${description}\n${line}` : line } })

    for (const [id, { data, remark }] of changes) {
      const row = byId.get(id)!
      const conflict = conflictById.get(id)
      const proposal = { ...data, ...bindings.get(id)! }
      await tx.pullRequest.update({
        where: { id, batchId, appliedAt: null },
        data: {
          ...proposal,
          hasConflict: !!conflict?.hasConflict,
          conflictReason: conflict?.hasConflict ? conflict.impact ?? null : null,
          remark: mergeMiaomiaoReviewRemark(row, proposal, remark),
          ...resetVotesForProposalEdit(row, proposal),
        },
      })
      await tx.codeConflict.deleteMany({ where: { pullRequestId: id } })
      if (conflict?.hasConflict && conflict.currentPhrase) {
        await tx.codeConflict.create({
          data: { code: conflict.code, currentWord: conflict.currentPhrase.word, proposedWord: data.word!, pullRequestId: id },
        })
      }
    }

    await tx.pullRequestDependency.deleteMany({
      where: { OR: [{ dependent: { batchId } }, { dependsOn: { batchId } }] },
    })
    await buildDependencies(after, afterResults, tx)

    const items = await tx.pullRequest.findMany({ where: { id: { in: [...changes.keys()] } }, orderBy: { id: 'asc' } })
    return { contentVersion: expectedContentVersion + 1, description: line, items }
  }, { timeout: 30_000 })
}
