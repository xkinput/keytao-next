import { moveReviewSignature } from '@/lib/services/batchCodeMove'
import { createPhraseTargetFingerprint } from '@/lib/services/phraseTargetBinding'

export function codeMoveFixture() {
  const target = {
    id: 23, word: '较妥', code: 'jctl', type: 'Phrase' as const,
    status: 'Finish' as const, weight: 100, remark: null, userId: 42,
  }
  const common = {
    action: 'Create' as 'Create' | 'Delete',
    word: '较妥', type: 'Phrase' as const, oldWord: null, weight: 100,
    appliedAt: null, hasConflict: false, conflictReason: null,
    targetPhraseId: null as number | null, targetFingerprint: null as string | null,
    needsManualReview: false, remark: null as string | null,
  }
  const source = {
    ...common, id: 5134, action: 'Delete' as const, code: 'jctl', targetPhraseId: target.id,
    targetFingerprint: createPhraseTargetFingerprint(target),
  }
  const destination = { ...common, id: 5135, code: 'jctlv', needsManualReview: true }
  const replacement = { ...common, id: 5133, word: '交托', code: 'jctl' }
  const generatedAt = '2026-12-05T13:10:00Z'
  for (const row of [source, destination]) {
    row.remark = [
      '--- miao-review:start ---', '本喵复审：通过', `时间：${generatedAt}`,
      `搬移复审签名：${moveReviewSignature(row, generatedAt)}`, '--- miao-review:end ---',
    ].join('\n')
  }
  return { target, source, destination, replacement }
}
