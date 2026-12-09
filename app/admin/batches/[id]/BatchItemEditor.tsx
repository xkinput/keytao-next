import { useMemo, useRef, useState } from 'react'
import { Button, Chip, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from '@/lib/heroui-compat'
import { IconArrowDown, IconArrowUp, IconGripVertical } from '@tabler/icons-react'
import { apiRequest } from '@/lib/hooks/useSWR'
import { getPhraseTypeOptions } from '@/lib/constants/phraseTypes'
import { stripMiaomiaoReviewRemark } from '@/lib/services/miaomiaoReviewRemark'
import { groupCodeChains } from '@/lib/services/reviewChainCodes'

export interface EditorRow {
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
const ACTIONS = {
  Create: { label: '新增', color: 'success' },
  Change: { label: '修改', color: 'warning' },
  Delete: { label: '删除', color: 'danger' },
} as const
const TYPE_OPTIONS = getPhraseTypeOptions()
const inputClass = 'h-8 rounded-md border border-default-300 bg-transparent px-2 text-sm'

const draftOf = (row: EditorRow): Draft => ({
  word: row.word ?? '', oldWord: row.oldWord ?? '', code: row.code ?? '', type: row.type ?? '',
  weight: row.weight == null ? '' : String(row.weight), remark: stripMiaomiaoReviewRemark(row.remark),
})

const errorMessage = (error: unknown, fallback: string) => {
  const info = (error as { info?: { error?: string; conflicts?: { id: number; impact?: string }[] } })?.info
  const conflicts = info?.conflicts?.map(conflict => `#${conflict.id} ${conflict.impact ?? ''}`.trim()) ?? []
  return [info?.error ?? (error as Error)?.message ?? fallback, ...conflicts].join('\n')
}

export default function BatchItemEditor({ batchId, contentVersion, rows, onSaved, onRefresh, onCancel }: {
  batchId: string
  contentVersion: number
  rows: readonly EditorRow[]
  onSaved: (saved: SavedEdits) => Promise<void>
  onRefresh: () => Promise<void>
  onCancel: () => void
}) {
  const editable = useMemo(() => rows.filter(row => !row.appliedAt), [rows])
  const originals = useMemo(() => new Map(editable.map(row => [row.id, draftOf(row)])), [editable])
  const chainOf = useMemo(() => new Map(groupCodeChains(editable.flatMap(row =>
    row.action === 'Create' && row.code ? [{ id: row.id, code: row.code, type: row.type ?? 'Phrase' }] : [],
  )).flatMap((chain, index) => chain.length > 1 ? chain.map(row => [row.id, index] as const) : [])), [editable])
  const [order, setOrder] = useState(() => [...editable].sort((a, b) => (a.type ?? '').localeCompare(b.type ?? '') ||
    (a.code ?? '').localeCompare(b.code ?? '') || (a.weight ?? Infinity) - (b.weight ?? Infinity) || a.id - b.id).map(row => row.id))
  const [drafts, setDrafts] = useState(() => Object.fromEntries(originals))
  // Chains whose codes came from a drag plan, and rows whose code the admin typed since.
  const [dragged, setDragged] = useState<ReadonlySet<number>>(() => new Set())
  const [manual, setManual] = useState<ReadonlySet<number>>(() => new Set())
  const [planning, setPlanning] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<{ message: string; stale: boolean } | null>(null)
  const dragging = useRef<number | null>(null)
  const byId = new Map(editable.map(row => [row.id, row]))

  const diffsOf = (id: number) => FIELDS.flatMap(([key, label]) => {
    const before = originals.get(id)![key]
    const after = drafts[id][key]
    return before === after ? [] : [{ key, label, before, after }]
  })
  const changedIds = order.filter(id => diffsOf(id).length > 0)
  const planned = (id: number) => dragged.has(chainOf.get(id) ?? -1) && !manual.has(id)
  const unplaced = order.filter(id => planned(id) && !drafts[id].code)

  const chainMembers = (chain: number) => order.filter(id => chainOf.get(id) === chain)
  const move = async (id: number, targetId: number) => {
    const chain = chainOf.get(id)
    if (planning || saving || chain === undefined || id === targetId || chainOf.get(targetId) !== chain) return
    const members = chainMembers(chain)
    const slots = order.flatMap((rowId, index) => chainOf.get(rowId) === chain ? [index] : [])
    const moved = members.filter(member => member !== id)
    moved.splice(members.indexOf(targetId), 0, id)
    setOrder(current => {
      const next = [...current]
      slots.forEach((slot, index) => { next[slot] = moved[index] })
      return next
    })
    setPlanning(true)
    try {
      const { codes } = await apiRequest<{ codes: { id: number; code: string | null }[] }>(
        `/api/admin/batches/${batchId}/items/code-plan`,
        { method: 'POST', body: { rows: moved.map(member => ({ id: member, word: drafts[member].word })) } },
      )
      setDrafts(current => ({
        ...current,
        ...Object.fromEntries(codes.map(({ id: codeId, code }) => [codeId, { ...current[codeId], code: code ?? '' }])),
      }))
      setDragged(current => new Set(current).add(chain))
      setManual(current => new Set([...current].filter(member => !moved.includes(member))))
      setFailure(null)
    } catch (error) {
      setFailure({ message: errorMessage(error, '计算编码失败'), stale: false })
    } finally {
      setPlanning(false)
    }
  }

  const save = async () => {
    setSaving(true)
    setFailure(null)
    try {
      const typed = order.filter(id => manual.has(id) && dragged.has(chainOf.get(id) ?? -1))
      const items = order.filter(id => changedIds.includes(id) || typed.includes(id)).map(id => {
        const draft = drafts[id]
        const original = originals.get(id)!
        const weight = draft.weight.trim()
        return {
          id, word: draft.word, oldWord: draft.oldWord || null, code: draft.code, type: draft.type || null,
          ...(draft.weight === original.weight ? {} : { weight: weight === '' ? null : /^-?\d+$/.test(weight) ? Number(weight) : weight }),
          ...(draft.remark === original.remark ? {} : { remark: draft.remark || null }),
          ...(typed.includes(id) ? { manualCode: true } : {}),
        }
      })
      const chains = [...dragged].map(chainMembers)
      await onSaved(await apiRequest<SavedEdits>(`/api/admin/batches/${batchId}/items/edit`, {
        method: 'POST', body: { expectedContentVersion: contentVersion, items, chains },
      }))
    } catch (error) {
      setFailure({ message: errorMessage(error, '保存修改失败'), stale: (error as { status?: number })?.status === 409 })
    } finally {
      setSaving(false)
    }
  }

  const setField = (id: number, key: keyof Draft, value: string) =>
    setDrafts(current => ({ ...current, [id]: { ...current[id], [key]: value } }))

  return (
    <section aria-label="编辑词条" className="space-y-2">
      <div className="sticky top-16 z-20 flex flex-wrap items-center gap-2 rounded-lg border border-default-200 bg-background px-3 py-2">
        <Button size="sm" color="primary" isDisabled={!changedIds.length || planning || unplaced.length > 0} onPress={() => setConfirming(true)}>
          保存修改（{changedIds.length}）
        </Button>
        <Button size="sm" variant="light" isDisabled={saving} onPress={onCancel}>取消编辑</Button>
        {failure && !confirming && <p role="alert" className="whitespace-pre-wrap text-small text-danger">{failure.message}</p>}
      </div>
      <ol className="space-y-1">
        {order.map(id => {
          const row = byId.get(id)!
          const draft = drafts[id]
          const chain = chainOf.get(id)
          const members = chain === undefined ? [] : chainMembers(chain)
          const position = members.indexOf(id)
          const diffs = diffsOf(id)
          const action = ACTIONS[row.action]
          const word = draft.word || row.word || '词条'
          return (
            <li key={id} data-edit-item={id}
              onDragOver={event => {
                if (dragging.current !== null && chain !== undefined && chainOf.get(dragging.current) === chain) event.preventDefault()
              }}
              onDrop={event => {
                event.preventDefault()
                const source = dragging.current
                dragging.current = null
                if (source !== null) void move(source, id)
              }}
              className={`rounded-md border px-2 py-1.5 ${diffs.length ? 'border-warning bg-warning-50/40' : 'border-default-200'}`}>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {chain === undefined ? <span className="w-[5.5rem] shrink-0" aria-hidden="true" /> : (
                  <span className="flex w-[5.5rem] shrink-0 items-center">
                    <span role="img" aria-label={`拖动「${word}」调整顺序`} draggable={!planning && !saving}
                      className="cursor-grab p-1" onDragStart={event => {
                        dragging.current = id
                        event.dataTransfer.setData('text/plain', String(id))
                        event.dataTransfer.effectAllowed = 'move'
                      }} onDragEnd={() => { dragging.current = null }}>
                      <IconGripVertical className="size-4" aria-hidden="true" />
                    </span>
                    <Button isIconOnly size="sm" variant="light" aria-label={`上移「${word}」`}
                      isDisabled={position <= 0 || planning} onPress={() => void move(id, members[position - 1])}>
                      <IconArrowUp className="size-4" aria-hidden="true" />
                    </Button>
                    <Button isIconOnly size="sm" variant="light" aria-label={`下移「${word}」`}
                      isDisabled={position >= members.length - 1 || planning} onPress={() => void move(id, members[position + 1])}>
                      <IconArrowDown className="size-4" aria-hidden="true" />
                    </Button>
                  </span>
                )}
                <span className="w-12 tabular-nums text-default-500">#{id}</span>
                <Chip size="sm" variant="flat" color={action.color}>{action.label}</Chip>
                {row.action === 'Change' && (
                  <input aria-label={`#${id} 旧词`} className={`${inputClass} w-28`} value={draft.oldWord}
                    onChange={event => setField(id, 'oldWord', event.target.value)} />
                )}
                <input aria-label={`#${id} 词`} className={`${inputClass} w-32`} value={draft.word}
                  onChange={event => setField(id, 'word', event.target.value)} />
                <input aria-label={`#${id} 编码`} aria-invalid={unplaced.includes(id) || undefined}
                  className={`${inputClass} w-24 font-mono ${unplaced.includes(id) ? 'border-danger' : ''}`} value={draft.code}
                  onChange={event => {
                    setField(id, 'code', event.target.value)
                    setManual(current => new Set(current).add(id))
                  }} />
                {unplaced.includes(id) && <span className="text-xs text-danger">无可用编码</span>}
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
              {diffs.length > 0 && (
                <p className="mt-1 flex flex-wrap gap-x-4 pl-[5.5rem] font-mono text-xs text-warning-700 max-sm:pl-0">
                  {diffs.map(diff => (
                    <span key={diff.key}>{diff.label} <del>{diff.before || '空'}</del> → <ins className="no-underline font-semibold">{diff.after || '空'}</ins></span>
                  ))}
                </p>
              )}
            </li>
          )
        })}
      </ol>

      {confirming && (
        <Modal isOpen onClose={() => !saving && setConfirming(false)} size="lg">
          <ModalContent aria-labelledby="batch-edit-confirm-title">
            <ModalHeader id="batch-edit-confirm-title">确认保存 {changedIds.length} 条修改？</ModalHeader>
            <ModalBody>
              <ul className="max-h-72 space-y-1 overflow-auto font-mono text-small">
                {changedIds.map(id => (
                  <li key={id}>#{id} {drafts[id].word}：{diffsOf(id).map(diff => `${diff.label} ${diff.before || '空'} → ${diff.after || '空'}`).join('；')}</li>
                ))}
              </ul>
              {failure && <p role="alert" className="whitespace-pre-wrap text-small text-danger">{failure.message}</p>}
            </ModalBody>
            <ModalFooter>
              <Button type="button" variant="light" isDisabled={saving} onPress={() => setConfirming(false)}>取消</Button>
              {failure?.stale ? (
                <Button type="button" color="primary" onPress={() => void onRefresh()}>刷新</Button>
              ) : (
                <Button type="button" color="primary" isLoading={saving} onPress={() => void save()}>确认保存</Button>
              )}
            </ModalFooter>
          </ModalContent>
        </Modal>
      )}
    </section>
  )
}
