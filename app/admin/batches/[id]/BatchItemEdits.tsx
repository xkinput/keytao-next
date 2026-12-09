import { useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { Button, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from '@/lib/heroui-compat'
import { IconGripVertical, IconPencil } from '@tabler/icons-react'
import { apiRequest } from '@/lib/hooks/useSWR'
import { getPhraseTypeOptions } from '@/lib/constants/phraseTypes'
import { stripMiaomiaoReviewRemark } from '@/lib/services/miaomiaoReviewRemark'
import { groupCodeChains } from '@/lib/services/reviewChainCodes'

export interface EditableRow {
  id: number
  action: 'Create' | 'Change' | 'Delete'
  word: string | null
  oldWord?: string | null
  code: string | null
  type?: string | null
  weight: number | null
  remark: string | null
  appliedAt?: string | null
}

export type SavedEdits = { contentVersion: number; items: { id: number }[] }

type Draft = Record<'word' | 'oldWord' | 'code' | 'type' | 'weight' | 'remark', string>
const FIELDS = [['oldWord', '旧词'], ['word', '词'], ['code', '编码'], ['weight', '权重'], ['type', '类型'], ['remark', '备注']] as const
const TYPE_OPTIONS = getPhraseTypeOptions()
const NO_ROWS: readonly EditableRow[] = []
const inputClass = 'h-7 rounded-md border border-default-400 bg-transparent px-2 text-xs text-inherit'
const iconClass = 'grid size-8 shrink-0 place-items-center rounded-md max-lg:pointer-coarse:size-11'

const draftOf = (row: EditableRow): Draft => ({
  word: row.word ?? '', oldWord: row.oldWord ?? '', code: row.code ?? '', type: row.type ?? '',
  weight: row.weight == null ? '' : String(row.weight), remark: stripMiaomiaoReviewRemark(row.remark),
})

const errorMessage = (error: unknown, fallback: string) => {
  const info = (error as { info?: { error?: string; conflicts?: { id: number; impact?: string }[] } })?.info
  const conflicts = info?.conflicts?.map(conflict => `#${conflict.id} ${conflict.impact ?? ''}`.trim()) ?? []
  return [info?.error ?? (error as Error)?.message ?? fallback, ...conflicts].join('\n')
}

/**
 * Staged admin edits on the review list: drag a row within its code chain to
 * re-plan codes, or open one row for inline editing, then save all at once.
 */
export function useBatchItemEdits({ batchId, contentVersion, rows = NO_ROWS, enabled }: {
  batchId: string
  contentVersion: number
  rows?: readonly EditableRow[]
  enabled: boolean
}) {
  const originals = useMemo(() => new Map(enabled
    ? rows.filter(row => !row.appliedAt).map(row => [row.id, draftOf(row)] as const)
    : []), [enabled, rows])
  const chains = useMemo(() => groupCodeChains(rows.flatMap(row =>
    originals.has(row.id) && row.action === 'Create' && row.code ? [{ id: row.id, code: row.code, type: row.type ?? 'Phrase' }] : [],
  )).filter(chain => chain.length > 1).map(chain => chain.map(row => row.id)), [originals, rows])
  const chainOf = useMemo(() => new Map(chains.flatMap((chain, index) => chain.map(id => [id, index] as const))), [chains])
  // Dragged chains in their new order, and rows whose code the admin typed since.
  const [orders, setOrders] = useState<Record<number, number[]>>({})
  const [drafts, setDrafts] = useState<Record<number, Draft>>({})
  const [manual, setManual] = useState<ReadonlySet<number>>(() => new Set())
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set())
  const [baseVersion, setBaseVersion] = useState(contentVersion)
  const [planning, setPlanning] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<{ message: string; stale: boolean } | null>(null)
  const dragging = useRef<number | null>(null)

  const current = (id: number) => drafts[id] ?? originals.get(id)!
  const diffsOf = (id: number) => {
    const before = originals.get(id)
    if (!before) return []
    const after = current(id)
    return FIELDS.flatMap(([key, label]) => before[key] === after[key] ? [] : [{ key, label, before: before[key], after: after[key] }])
  }
  const ids = [...originals.keys()]
  const changedIds = ids.filter(id => diffsOf(id).length > 0)
  const dirty = changedIds.length > 0
  const dragged = (id: number) => orders[chainOf.get(id) ?? -1] !== undefined
  const unplaced = ids.filter(id => dragged(id) && !manual.has(id) && !current(id).code)
  const busy = planning || saving
  const members = (chain: number) => orders[chain] ?? chains[chain]
  // Review decisions bump the batch version, so staged edits keep the version they started from.
  const startEdit = () => { if (!dirty) setBaseVersion(contentVersion) }

  const discard = () => {
    setOrders({})
    setDrafts({})
    setManual(new Set())
    setOpen(new Set())
    setConfirming(false)
    setFailure(null)
  }

  const move = async (id: number, targetId: number) => {
    const chain = chainOf.get(id)
    if (busy || chain === undefined || id === targetId || chainOf.get(targetId) !== chain) return
    const before = members(chain)
    const moved = before.filter(member => member !== id)
    moved.splice(before.indexOf(targetId), 0, id)
    setPlanning(true)
    try {
      const { codes } = await apiRequest<{ codes: { id: number; code: string | null }[] }>(
        `/api/admin/batches/${batchId}/items/code-plan`,
        { method: 'POST', body: { rows: moved.map(member => ({ id: member, word: current(member).word })) } },
      )
      startEdit()
      setOrders(state => ({ ...state, [chain]: moved }))
      setDrafts(state => ({
        ...state,
        ...Object.fromEntries(codes.map(({ id: codeId, code }) => [codeId, { ...(state[codeId] ?? originals.get(codeId)!), code: code ?? '' }])),
      }))
      setManual(state => new Set([...state].filter(member => !moved.includes(member))))
      // A row left without a free code opens so the admin can type one.
      setOpen(state => new Set([...state, ...codes.filter(({ code }) => !code).map(({ id: codeId }) => codeId)]))
      setFailure(null)
    } catch (error) {
      setFailure({ message: errorMessage(error, '计算编码失败'), stale: false })
    } finally {
      setPlanning(false)
    }
  }

  const setField = (id: number, key: keyof Draft, value: string) => {
    startEdit()
    setDrafts(state => ({ ...state, [id]: { ...(state[id] ?? originals.get(id)!), [key]: value } }))
    if (key === 'code') setManual(state => new Set(state).add(id))
  }

  const toggle = (id: number) => setOpen(state => {
    const next = new Set(state)
    if (!next.delete(id)) next.add(id)
    return next
  })

  const save = async (onSaved: (saved: SavedEdits) => Promise<void>) => {
    setSaving(true)
    setFailure(null)
    try {
      const typed = ids.filter(id => manual.has(id) && dragged(id))
      const items = ids.filter(id => changedIds.includes(id) || typed.includes(id)).map(id => {
        const draft = current(id)
        const original = originals.get(id)!
        const weight = draft.weight.trim()
        return {
          id, word: draft.word, oldWord: draft.oldWord || null, code: draft.code, type: draft.type || null,
          ...(draft.weight === original.weight ? {} : { weight: weight === '' ? null : /^-?\d+$/.test(weight) ? Number(weight) : weight }),
          ...(draft.remark === original.remark ? {} : { remark: draft.remark || null }),
          ...(typed.includes(id) ? { manualCode: true } : {}),
        }
      })
      await onSaved(await apiRequest<SavedEdits>(`/api/admin/batches/${batchId}/items/edit`, {
        method: 'POST', body: { expectedContentVersion: baseVersion, items, chains: Object.values(orders) },
      }))
      discard()
    } catch (error) {
      setFailure({ message: errorMessage(error, '保存修改失败'), stale: (error as { status?: number })?.status === 409 })
    } finally {
      setSaving(false)
    }
  }

  /** Drop target props for a row's review block. */
  const dropProps = (id: number) => {
    const chain = chainOf.get(id)
    if (chain === undefined) return {}
    const source = () => {
      const from = dragging.current
      return from !== null && from !== id && chainOf.get(from) === chain ? from : null
    }
    return {
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (source() === null) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        const from = source()
        if (from === null) return
        event.preventDefault()
        dragging.current = null
        void move(from, id)
      },
    }
  }

  /** Drag handle and edit icon for one row. */
  const handles = (id: number, word: string): ReactNode => {
    if (!originals.has(id)) return null
    const chain = chainOf.get(id)
    const order = chain === undefined ? [] : members(chain)
    const position = order.indexOf(id)
    return (
      <span className="flex shrink-0 items-center">
        {chain === undefined ? <span className={iconClass} aria-hidden="true" /> : (
          <span role="button" tabIndex={0} draggable={!busy} aria-label={`拖动「${word}」`} title="拖动"
            aria-keyshortcuts="ArrowUp ArrowDown" aria-disabled={busy || undefined}
            className={`${iconClass} ${busy ? '' : 'cursor-grab'} hover:bg-default-500/20 focus-visible:outline-2 focus-visible:outline-primary`}
            onDragStart={event => {
              if (busy) return event.preventDefault()
              dragging.current = id
              event.dataTransfer.setData('text/plain', String(id))
              event.dataTransfer.effectAllowed = 'move'
            }}
            onDragEnd={() => { dragging.current = null }}
            onKeyDown={event => {
              const target = event.key === 'ArrowUp' ? order[position - 1] : event.key === 'ArrowDown' ? order[position + 1] : undefined
              if (target === undefined) return
              event.preventDefault()
              void move(id, target)
            }}>
            <IconGripVertical className="size-4" aria-hidden="true" />
          </span>
        )}
        <Button isIconOnly type="button" size="sm" variant={open.has(id) ? 'flat' : 'light'}
          className="h-8 w-8 min-w-0 text-inherit max-lg:pointer-coarse:min-h-11 max-lg:pointer-coarse:min-w-11"
          aria-label={`编辑「${word}」`} title="编辑" aria-pressed={open.has(id)} isDisabled={saving} onPress={() => toggle(id)}>
          <IconPencil className="size-4" aria-hidden="true" />
        </Button>
      </span>
    )
  }

  /** Inline fields of an opened row, and the staged changes of any row. */
  const fields = (row: EditableRow): ReactNode => {
    const { id } = row
    if (!originals.has(id)) return null
    const draft = current(id)
    const diffs = diffsOf(id)
    const noCode = unplaced.includes(id)
    if (!open.has(id) && !diffs.length) return null
    return (
      <div className="mt-1 space-y-1 font-sans text-xs">
        {open.has(id) && (
          <div className="flex flex-wrap items-center gap-2">
            {row.action === 'Change' && (
              <input aria-label={`#${id} 旧词`} className={`${inputClass} w-28`} value={draft.oldWord}
                onChange={event => setField(id, 'oldWord', event.target.value)} />
            )}
            <input aria-label={`#${id} 词`} className={`${inputClass} w-32`} value={draft.word}
              onChange={event => setField(id, 'word', event.target.value)} />
            <input aria-label={`#${id} 编码`} aria-invalid={noCode || undefined}
              className={`${inputClass} w-24 font-mono ${noCode ? 'border-danger' : ''}`} value={draft.code}
              onChange={event => setField(id, 'code', event.target.value)} />
            <input aria-label={`#${id} 权重`} inputMode="numeric" placeholder="自动" className={`${inputClass} w-20 tabular-nums`}
              value={draft.weight} onChange={event => setField(id, 'weight', event.target.value)} />
            <select aria-label={`#${id} 类型`} className={inputClass} value={draft.type}
              onChange={event => setField(id, 'type', event.target.value)}>
              {!row.type && <option value="">自动</option>}
              {TYPE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
            <input aria-label={`#${id} 备注`} className={`${inputClass} min-w-40 flex-1`} value={draft.remark}
              onChange={event => setField(id, 'remark', event.target.value)} />
          </div>
        )}
        {diffs.length > 0 && (
          <p className="flex flex-wrap gap-x-4 font-mono text-warning">
            {diffs.map(diff => (
              <span key={diff.key}>{diff.label} <del>{diff.before || '空'}</del> → <ins className="font-semibold no-underline">{diff.after || '空'}</ins></span>
            ))}
            {noCode && <span className="text-danger">无可用编码</span>}
          </p>
        )}
      </div>
    )
  }

  /** Save and discard controls, shown only while edits are staged. */
  const toolbar = ({ onSaved, onRefresh }: { onSaved: (saved: SavedEdits) => Promise<void>; onRefresh: () => Promise<void> }) => (
    (dirty || failure) && (
      <div className="flex flex-wrap items-center gap-2">
        {dirty && <>
          <Button size="sm" color="primary" isDisabled={busy || unplaced.length > 0} onPress={() => setConfirming(true)}>
            保存修改（{changedIds.length}）
          </Button>
          <Button size="sm" variant="light" isDisabled={saving} onPress={discard}>放弃修改</Button>
        </>}
        {failure && !confirming && <p role="alert" className="whitespace-pre-wrap text-small text-danger">{failure.message}</p>}
        {confirming && (
          <Modal isOpen onClose={() => !saving && setConfirming(false)} size="lg">
            <ModalContent aria-labelledby="batch-edit-confirm-title">
              <ModalHeader id="batch-edit-confirm-title">确认保存 {changedIds.length} 条修改？</ModalHeader>
              <ModalBody>
                <ul className="max-h-72 space-y-1 overflow-auto font-mono text-small">
                  {changedIds.map(id => (
                    <li key={id}>#{id} {current(id).word}：{diffsOf(id).map(diff => `${diff.label} ${diff.before || '空'} → ${diff.after || '空'}`).join('；')}</li>
                  ))}
                </ul>
                {failure && <p role="alert" className="whitespace-pre-wrap text-small text-danger">{failure.message}</p>}
              </ModalBody>
              <ModalFooter>
                <Button type="button" variant="light" isDisabled={saving} onPress={() => setConfirming(false)}>取消</Button>
                {failure?.stale ? (
                  <Button type="button" color="primary" onPress={() => { discard(); void onRefresh() }}>刷新</Button>
                ) : (
                  <Button type="button" color="primary" isLoading={saving} onPress={() => void save(onSaved)}>确认保存</Button>
                )}
              </ModalFooter>
            </ModalContent>
          </Modal>
        )}
      </div>
    )
  )

  return { dirty, busy, dropProps, handles, fields, toolbar }
}
