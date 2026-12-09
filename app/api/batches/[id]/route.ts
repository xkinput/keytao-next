import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { splitBatchDescription } from '@/lib/batchDescription'
import { countBatchItems, getAdminBatchStatus } from '@/lib/batchPublished'
import { batchSyncStatusSelect } from '@/lib/batchReviewSummary'
import { checkIsAdmin } from '@/lib/adminAuth'
import { buildBatchAiReviewItems } from '@/lib/services/batchAiReviewService'
import { getItemReviewProgress, reviewNotesInclude } from '@/lib/services/batchItemReview'
import { isBotPreapprovedOnlySubmittedBatch } from '@/lib/services/batchWithdrawService'

// GET /api/batches/:id - Get batch details
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const batch = await prisma.batch.findUnique({
      where: { id },
      omit: { rejectionRead: true },
      include: {
        syncTask: batchSyncStatusSelect,
        creator: {
          select: {
            id: true,
            name: true,
            nickname: true
          }
        },
        sourceIssue: {
          select: {
            id: true,
            title: true,
            content: true
          }
        },
        pullRequests: {
          include: {
            phrase: true,
            reviewNotes: reviewNotesInclude,
            dependencies: {
              include: {
                dependsOn: {
                  select: {
                    id: true,
                    word: true,
                    code: true,
                    appliedAt: true,
                  }
                }
              }
            },
            dependedBy: {
              include: {
                dependent: {
                  select: {
                    id: true,
                    word: true,
                    code: true
                  }
                }
              }
            },
            conflicts: true
          },
          orderBy: {
            createAt: 'asc'
          }
        }
      }
    })

    if (!batch || (batch.status === 'Draft' && batch.creatorId !== (await getSession())?.id)) {
      return NextResponse.json({ error: '批次不存在' }, { status: 404 })
    }

    // Calculate dynamic weights and conflicts for all PRs in batch
    const { checkBatchConflictsWithWeight } = await import('@/lib/services/batchConflictService')
    type ConflictResult = Awaited<ReturnType<typeof checkBatchConflictsWithWeight>>[number]

    const currentItems = batch.pullRequests.filter(pr => !pr.appliedAt)
    const prItems = currentItems.map(pr => ({
      id: String(pr.id),
      action: pr.action as 'Create' | 'Change' | 'Delete',
      word: pr.word || '',
      oldWord: pr.oldWord || undefined,
      code: pr.code || '',
      type: pr.type || 'Phrase',
      weight: pr.weight || undefined,
    }))

    let conflictResults: ConflictResult[] = []
    if (prItems.length > 0) {
      conflictResults = await checkBatchConflictsWithWeight(prItems)
    }

    // Compute dependencies dynamically from conflict results (avoids stale DB records)
    const dynamicDepsOf = new Map<number, { dependsOn: { id: number; word: string; code: string } }[]>()
    const dynamicDependedBy = new Map<number, { dependent: { id: number; word: string; code: string } }[]>()

    for (let i = 0; i < conflictResults.length; i++) {
      const resolvedSuggestion = conflictResults[i].conflict.suggestions?.find(
        (s: { action?: string }) => s.action === 'Resolved'
      )
      if (resolvedSuggestion?.resolverIndex === undefined) continue

      const resolverPR = currentItems[resolvedSuggestion.resolverIndex]
      const dependentPR = currentItems[i]
      if (!resolverPR || !dependentPR || resolverPR.id === dependentPR.id) continue

      const depEntry = { dependsOn: { id: resolverPR.id, word: resolverPR.word || '', code: resolverPR.code || '' } }
      const byEntry = { dependent: { id: dependentPR.id, word: dependentPR.word || '', code: dependentPR.code || '' } }

      if (!dynamicDepsOf.has(dependentPR.id)) dynamicDepsOf.set(dependentPR.id, [])
      dynamicDepsOf.get(dependentPR.id)!.push(depEntry)

      if (!dynamicDependedBy.has(resolverPR.id)) dynamicDependedBy.set(resolverPR.id, [])
      dynamicDependedBy.get(resolverPR.id)!.push(byEntry)
    }

    // Enrich PRs with dynamic weight, conflict information, and fresh dependencies
    const enrichedPRs = batch.pullRequests.map(pr => {
      const conflictResult = conflictResults.find(r => r.id === String(pr.id))
      return {
        ...pr,
        // Use calculated weight for display (for Create operations, this is the real weight)
        weight: conflictResult?.calculatedWeight ?? pr.weight,
        conflictInfo: conflictResult?.conflict,
        dependencies: [...pr.dependencies, ...(dynamicDepsOf.get(pr.id) ?? [])
          .filter(entry => !pr.dependencies.some(dependency => dependency.dependsOnId === entry.dependsOn.id))],
        dependedBy: [...pr.dependedBy, ...(dynamicDependedBy.get(pr.id) ?? [])
          .filter(entry => !pr.dependedBy.some(dependency => dependency.dependentId === entry.dependent.id))],
      }
    })

    const shouldExposeAiReview = batch.status !== 'Draft' && enrichedPRs.length > 0
    const aiItems = shouldExposeAiReview ? await buildBatchAiReviewItems(enrichedPRs) : []
    const aiItemsByPrId = new Map(aiItems.map(item => [item.prId, item]))
    const reviewedPRs = aiItems.length
      ? enrichedPRs.map(pr => ({
        ...pr,
        aiReview: aiItemsByPrId.get(pr.id),
      }))
      : enrichedPRs

    const canWithdraw = batch.status === 'Submitted' && (
      !batch.itemReviewStarted || await isBotPreapprovedOnlySubmittedBatch(prisma, batch)
    )

    const { syncTask, ...batchData } = batch
    return NextResponse.json({
      batch: {
        ...batchData,
        reviewStatus: getAdminBatchStatus({ status: batch.status, syncTask }),
        ...countBatchItems(batch.pullRequests),
        canWithdraw,
        pullRequests: reviewedPRs,
        reviewProgress: getItemReviewProgress(batch.pullRequests, conflictResults),
      }
    }, batch.status === 'Draft' ? { headers: { 'Cache-Control': 'private, no-store' } } : undefined)
  } catch (error) {
    console.error('Get batch error:', error)
    return NextResponse.json({ error: '获取批次失败' }, { status: 500 })
  }
}

// PATCH /api/batches/:id - Update batch
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const session = await getSession()
    if (!session) {
      return NextResponse.json({ error: '未登录' }, { status: 401 })
    }

    const batch = await prisma.batch.findUnique({
      where: { id }
    })

    if (!batch) {
      return NextResponse.json({ error: '批次不存在' }, { status: 404 })
    }

    const isAdmin = await checkIsAdmin(session.id)
    if (batch.creatorId !== session.id && !isAdmin) {
      return NextResponse.json({ error: '无权限' }, { status: 403 })
    }

    const body = await request.json()
    const { description } = body
    // Only the creator's text is renamed and limited; the admin adjustment log stays at the end.
    const userText = typeof description === 'string' ? splitBatchDescription(description).userText.trim() : ''

    if (userText.length === 0 || userText.length > 200) {
      return NextResponse.json({ error: '批次名称不能为空' }, { status: 400 })
    }

    // Matching the read description turns a log appended meanwhile into a 409 instead of dropping it.
    const updated = await prisma.batch.update({
      where: { id, description: batch.description },
      data: { description: [userText, ...splitBatchDescription(batch.description).adjustments].join('\n') }
    }).catch(error => {
      if (error?.code === 'P2025') return null
      throw error
    })
    if (!updated) {
      return NextResponse.json({ error: '批次已被修改，请刷新后重试' }, { status: 409 })
    }

    return NextResponse.json({ batch: updated })
  } catch (error) {
    console.error('Update batch error:', error)
    return NextResponse.json({ error: '更新批次失败' }, { status: 500 })
  }
}

// DELETE /api/batches/:id - Delete batch (draft only)
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const session = await getSession()
    if (!session) {
      return NextResponse.json({ error: '未登录' }, { status: 401 })
    }

    const batch = await prisma.batch.findUnique({
      where: { id }
    })

    if (!batch) {
      return NextResponse.json({ error: '批次不存在' }, { status: 404 })
    }

    const isAdmin = await checkIsAdmin(session.id)
    if (batch.creatorId !== session.id && !isAdmin) {
      return NextResponse.json({ error: '无权限' }, { status: 403 })
    }

    if (batch.itemReviewStarted || (batch.status !== 'Draft' && batch.status !== 'Rejected')) {
      return NextResponse.json(
        { error: '不能删除审核中或已通过的批次' },
        { status: 400 }
      )
    }

    const deleted = await prisma.batch.deleteMany({
      where: {
        id,
        ...(isAdmin ? {} : { creatorId: session.id }),
        status: { in: ['Draft', 'Rejected'] },
        itemReviewStarted: false,
        contentVersion: batch.contentVersion,
      },
    })

    if (deleted.count !== 1) {
      return NextResponse.json(
        { error: '批次内容或状态已被其他操作修改，请刷新后重试' },
        { status: 409 }
      )
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Delete batch error:', error)
    return NextResponse.json({ error: '删除批次失败' }, { status: 500 })
  }
}
