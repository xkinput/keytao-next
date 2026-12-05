import type { PhraseType } from '@/lib/constants/phraseTypes'

export type BatchAiReviewVerdict = 'pass' | 'needs_attention' | 'manual_review'
export type BatchAiReviewStatus = 'pass' | 'attention' | 'manual_review'
export type BatchAiReviewSeverity = 'success' | 'warning' | 'danger' | 'default'
export type BatchAiReviewPriority = 'high' | 'medium' | 'low'

export interface BatchAiReviewRecord {
  reviewedBy: 'Miaomiao'
  source: 'bot-remark' | 'bot-llm' | 'bot-llm-fallback' | 'bot-lookup-transient' | 'system'
  summary: string
  pronunciation?: string
  priority?: BatchAiReviewPriority
  priorityReason?: string
  commonness?: { daily?: string; authority?: string }
  sources: string[]
  /** Explicit dictionary, encyclopedia, or other named reference sources. */
  authoritySources?: string[]
  /** Entity-context and language-common-sense evidence, kept separate from named references. */
  commonSenseSources?: string[]
  evidence: string[]
}

export type BatchReferenceValidation = 'match' | 'mismatch' | 'not_applicable'

export interface BatchReferenceReading {
  reading: string
  sources: string[]
  codeConsistent: boolean
}

export interface BatchReferenceEvidence {
  dictionaryPresent: boolean
  frequency: number | null
  validation: BatchReferenceValidation
  claimedReading?: string
  claimedReadingPresent?: boolean
  readings: BatchReferenceReading[]
  line: string
}

export interface BatchAiReviewItem {
  prId: number
  status: BatchAiReviewStatus
  severity: BatchAiReviewSeverity
  title: string
  reasons: string[]
  suggestions: string[]
  priority?: BatchAiReviewPriority
  priorityReason?: string
  reviewRecord?: BatchAiReviewRecord
  suggestedOrder?: { code: string; type: string; orderedWords: string[]; chainDigest: string }
  referenceEvidence?: BatchReferenceEvidence
}

export interface BatchAiReviewChainEntry {
  word: string
  oldWord?: string
  code: string
  type: PhraseType
  weight: number | null
  source: 'current' | 'draft'
  action?: string
  prId?: number
  referenceFrequency?: number
  dictionaryPresent?: boolean
}

export interface BatchAiReviewCodeChain {
  code: string
  type: PhraseType
  before: BatchAiReviewChainEntry[]
  after: BatchAiReviewChainEntry[]
  recommendations: string[]
}

export interface BatchAiReviewResult {
  verifiedMoveItemIds?: number[]
  reviewer: 'Miaomiao'
  generatedAt: string
  verdict: BatchAiReviewVerdict
  headline: string
  suggestedReviewNote: string
  riskCounts: {
    pass: number
    attention: number
    manualReview: number
    botReviewed: number
  }
  checklist: string[]
  items: BatchAiReviewItem[]
  codeChains: BatchAiReviewCodeChain[]
}
