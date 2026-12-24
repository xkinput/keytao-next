'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import {
  Card, CardBody, CardHeader, Button, Input, Chip, Divider,
  Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, useDisclosure,
} from '@/lib/heroui-compat'
import { IconCode, IconPlus, IconTrash, IconEye, IconEyeOff, IconKey } from '@tabler/icons-react'
import { useAPI, apiRequest } from '@/lib/hooks/useSWR'
import { useAuthStore } from '@/lib/store/auth'
import toast from 'react-hot-toast'

interface ApiKey {
  id: number
  name: string
  enabled: boolean
  disabledReason: string | null
  createdAt: string
  lastUsedAt: string | null
  requestCount: number
}

type KeyAction = (token?: string) => Promise<void>

const disabledLabels = new Map([
  ['inactive', '90 天未使用已停用'],
  ['password_changed', '改密码后已停用'],
])

async function requestKeyAction<T>(
  url: string,
  options: { method: 'POST' | 'PATCH'; body?: { name: string } | { enabled: boolean } },
  stepUpToken?: string,
): Promise<T> {
  if (!stepUpToken) return apiRequest<T>(url, options)

  const sessionToken = useAuthStore.getState().token
  const response = await fetch(url, {
    method: options.method,
    headers: {
      'Content-Type': 'application/json',
      'X-Step-Up-Token': stepUpToken,
      ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
    cache: 'no-store',
  })
  if (!response.ok) {
    const data: { error?: string } | null = await response.json().catch(() => null)
    throw new Error(data?.error ?? '请求失败')
  }
  return response.json()
}

export default function DeveloperPage() {
  const router = useRouter()
  const user = useAuthStore(state => state.user)

  if (!user) {
    return (
      <div className="min-h-[calc(100vh-4rem)] flex items-center justify-center">
        <Card>
          <CardBody>
            <p className="text-center text-default-500">请先登录</p>
            <Button color="primary" className="mt-4" onPress={() => router.push('/login')}>
              前往登录
            </Button>
          </CardBody>
        </Card>
      </div>
    )
  }

  return <DeveloperContent key={user.id} userId={user.id} />
}

function DeveloperContent({ userId }: { userId: number }) {
  const { data, mutate } = useAPI<{ keys: ApiKey[] }>('/api/developer/keys', { keepPreviousData: false })
  const { isOpen, onOpen, onClose } = useDisclosure()
  const [newKeyName, setNewKeyName] = useState('')
  const [createdPlaintext, setCreatedPlaintext] = useState<string | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const [enablingId, setEnablingId] = useState<number | null>(null)
  const [deletingId, setDeletingId] = useState<number | null>(null)
  const [stepUp, setStepUp] = useState<{ token: string; expiresAt: number } | null>(null)
  const [pendingAction, setPendingAction] = useState<KeyAction | null>(null)
  const [password, setPassword] = useState('')
  const [passwordError, setPasswordError] = useState('')
  const [isVerifying, setIsVerifying] = useState(false)

  useEffect(() => {
    if (!stepUp) return
    const timeout = window.setTimeout(() => {
      setStepUp(current => current === stepUp ? null : current)
    }, Math.max(0, stepUp.expiresAt - Date.now()))
    return () => window.clearTimeout(timeout)
  }, [stepUp])

  const runKeyAction = async (
    action: KeyAction,
    token = stepUp && stepUp.expiresAt > Date.now() ? stepUp.token : undefined,
  ) => {
    if (useAuthStore.getState().user?.id !== userId) return true
    try {
      await action(token)
    } catch (error) {
      if (error instanceof Error && error.message === 'step_up_required') {
        setStepUp(current => current?.token === token ? null : current)
        setPendingAction((current: KeyAction | null) => current ?? action)
        return false
      }
      toast.error(error instanceof Error ? error.message : '请求失败')
    }
    return true
  }

  const closeStepUp = () => {
    setPendingAction(null)
    setPassword('')
    setPasswordError('')
  }

  const verifyPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!pendingAction || !password || isVerifying || useAuthStore.getState().user?.id !== userId) return

    setIsVerifying(true)
    setPassword('')
    setPasswordError('')
    try {
      const { stepUpToken, expiresIn } = await apiRequest<{ stepUpToken: string; expiresIn: number }>('/api/auth/step-up', {
        method: 'POST',
        body: { password },
      })
      if (useAuthStore.getState().user?.id !== userId) return
      setStepUp({ token: stepUpToken, expiresAt: Date.now() + expiresIn * 1000 })
      if (await runKeyAction(pendingAction, stepUpToken)) closeStepUp()
    } catch (error) {
      setPasswordError(error instanceof Error ? error.message : '请求失败')
    } finally {
      setIsVerifying(false)
    }
  }

  const closeCreate = () => {
    if (isCreating && !createdPlaintext) return
    setCreatedPlaintext(null)
    onClose()
  }

  const handleCreate = async () => {
    const name = newKeyName.trim()
    if (!name || isCreating) return
    setIsCreating(true)
    try {
      await runKeyAction(async token => {
        const { key } = await requestKeyAction<{ key: { plaintextKey: string } }>('/api/developer/keys', {
          method: 'POST',
          body: { name },
        }, token)
        setCreatedPlaintext(key.plaintextKey)
        setNewKeyName('')
        await mutate()
        toast.success('API Key 创建成功')
      })
    } finally {
      setIsCreating(false)
    }
  }

  const handleEnable = async (id: number) => {
    if (enablingId !== null) return
    setEnablingId(id)
    try {
      await runKeyAction(async token => {
        await requestKeyAction(`/api/developer/keys/${id}`, { method: 'PATCH', body: { enabled: true } }, token)
        await mutate()
      })
    } finally {
      setEnablingId(null)
    }
  }

  const handleDelete = async (id: number) => {
    setDeletingId(id)
    try {
      await apiRequest(`/api/developer/keys/${id}`, { method: 'DELETE', withAuth: true })
      await mutate()
      toast.success('已删除')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '删除失败')
    } finally {
      setDeletingId(null)
    }
  }

  const keys = data?.keys ?? []

  return (
    <main className="min-h-dvh py-8 md:py-10">
      <div className="app-container max-w-5xl">
        <header className="mb-6 border-b border-default-200/70 pb-5">
          <p className="page-kicker">开放接口</p>
          <h1 className="page-title">开发者 API</h1>
          <p className="mt-2 text-sm text-default-500">通过 API Key 调用词库查询接口，频率限制：1 次/秒</p>
        </header>

        <div className="grid gap-6">
          {/* API Keys */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between w-full">
                <div className="flex items-center gap-2">
                  <IconKey aria-hidden="true" className="w-5 h-5" />
                  <h2 className="text-xl font-semibold">API Keys</h2>
                  <Chip size="sm" variant="flat">{keys.length} / 5</Chip>
                </div>
                <Button
                  size="sm"
                  color="primary"
                  startContent={<IconPlus aria-hidden="true" className="w-4 h-4" />}
                  onPress={onOpen}
                  isDisabled={keys.length >= 5}
                >
                  新建
                </Button>
              </div>
            </CardHeader>
            <CardBody>
              {keys.length === 0 ? (
                <p className="text-center text-default-400 py-8">暂无 API Key，点击新建开始使用</p>
              ) : (
                <div className="space-y-3">
                  {keys.map((k) => (
                    <div key={`${k.id}:${k.enabled}`} className="border border-divider rounded-lg p-4">
                      <div className="flex items-start justify-between gap-4">
                        <div className="flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2 mb-2">
                            <span className="font-medium">{k.name}</span>
                            <Chip size="sm" color={k.enabled ? 'success' : 'default'} variant="flat">
                              {k.enabled ? '启用' : disabledLabels.get(k.disabledReason ?? '') ?? '已停用'}
                            </Chip>
                          </div>
                          <ApiKeyValue apiKey={k} runKeyAction={runKeyAction} />
                          <p className="text-xs text-default-400 mt-2">
                            创建于 {new Date(k.createdAt).toLocaleString('zh-CN')}
                            {k.lastUsedAt && ` · 最近使用 ${new Date(k.lastUsedAt).toLocaleString('zh-CN')}`}
                            {` · 调用 ${k.requestCount} 次`}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          {!k.enabled && (
                            <Button size="sm" variant="flat" isLoading={enablingId === k.id} onPress={() => handleEnable(k.id)}>
                              启用
                            </Button>
                          )}
                          <Button
                            isIconOnly
                            size="sm"
                            color="danger"
                            variant="light"
                            aria-label={`删除 ${k.name}`}
                            isLoading={deletingId === k.id}
                            onPress={() => handleDelete(k.id)}
                          >
                            <IconTrash aria-hidden="true" className="w-4 h-4" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardBody>
          </Card>

          {/* Docs */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <IconCode aria-hidden="true" className="w-5 h-5" />
                <h2 className="text-xl font-semibold">接口文档</h2>
              </div>
            </CardHeader>
            <CardBody className="space-y-6">
              <p className="text-sm text-default-500">
                所有请求需在 Header 中携带 <code className="bg-default-100 px-1 rounded">X-API-Key: {'<your-key>'}</code>
              </p>

              <Divider />

              <ApiDoc
                method="GET"
                path="/api/v1/phrases/all"
                description="获取全量词条"
                params={[]}
                example={`curl -H "X-API-Key: kt_xxx" "/api/v1/phrases/all"`}
              />

              <Divider />

              <ApiDoc
                method="GET"
                path="/api/v1/phrases"
                description="查询词条列表"
                params={[
                  { name: 'search', desc: '搜索关键词（词或编码），可选' },
                  { name: 'type', desc: '类型过滤：Single / Phrase / Supplement / Symbol / Link / CSS / CSSSingle / English，可选' },
                  { name: 'page', desc: '页码，默认 1' },
                  { name: 'pageSize', desc: '每页数量，默认 20，最大 100' },
                ]}
                example={`curl -H "X-API-Key: kt_xxx" \\
  "/api/v1/phrases?search=中国&pageSize=10"`}
              />

              <Divider />

              <ApiDoc
                method="GET"
                path="/api/v1/phrases/by-code"
                description="按编码前缀查询词条"
                params={[
                  { name: 'code', desc: '编码前缀，必填' },
                  { name: 'page', desc: '页码，默认 1，每页 6 条' },
                ]}
                example={`curl -H "X-API-Key: kt_xxx" \\
  "/api/v1/phrases/by-code?code=gv"`}
              />

              <Divider />

              <ApiDoc
                method="GET"
                path="/api/v1/phrases/by-word"
                description="按词精确查询编码"
                params={[
                  { name: 'word', desc: '词，必填' },
                  { name: 'page', desc: '页码，默认 1，每页 6 条' },
                ]}
                example={`curl -H "X-API-Key: kt_xxx" \\
  "/api/v1/phrases/by-word?word=中国"`}
              />

              <Divider />

              <ApiDoc
                method="POST"
                path="/api/v1/phrases/by-code/batch"
                description="批量按编码精确查询词条，跨全部词库类型"
                params={[
                  { name: 'codes', desc: 'JSON body: 编码数组，最多 500 个' },
                ]}
                example={`curl -X POST -H "Content-Type: application/json" -H "X-API-Key: kt_xxx" \\
  -d '{"codes":["kls","kph","ssf"]}' \\
  "/api/v1/phrases/by-code/batch"`}
              />

              <Divider />

              <ApiDoc
                method="POST"
                path="/api/v1/phrases/by-word/batch"
                description="批量按词精确查询编码，跨全部词库类型"
                params={[
                  { name: 'words', desc: 'JSON body: 词条数组，最多 500 个' },
                ]}
                example={`curl -X POST -H "Content-Type: application/json" -H "X-API-Key: kt_xxx" \\
  -d '{"words":["北京","般若"]}' \\
  "/api/v1/phrases/by-word/batch"`}
              />

              <Divider />

              <ApiDoc
                method="GET / POST / DELETE"
                path="/api/v1/pull-requests/batch-draft"
                description="读取并以严格版本控制维护当前 API Key 所属用户的个人 API 草稿批次"
                params={[
                  { name: 'batchId', desc: 'GET query / POST / DELETE JSON body: 指定草稿；GET 不传则读取最新草稿' },
                  { name: 'expectedContentVersion', desc: 'POST / DELETE 必填：使用上次 GET 或写入响应返回的 contentVersion' },
                  { name: 'items', desc: 'POST JSON body: 草稿 PR 条目数组' },
                  { name: 'ids', desc: 'DELETE JSON body: 要删除的草稿 PR ID 数组' },
                ]}
                example={`curl -H "X-API-Key: kt_xxx" \\
  "/api/v1/pull-requests/batch-draft"

# 首次无草稿时使用 GET 返回的 contentVersion=0；后续同时回传 batchId 和最新版本
curl -X POST -H "Content-Type: application/json" -H "X-API-Key: kt_xxx" \\
  -d '{"expectedContentVersion":0,"items":[{"action":"Create","word":"示例词","code":"ulci","type":"Phrase","weight":100}]}' \\
  "/api/v1/pull-requests/batch-draft"`}
              />

              <Divider />

              <ApiDoc
                method="POST"
                path="/api/v1/batches/:id/submit"
                description="提交当前 API Key 所属用户的草稿或已拒绝批次进入审核（/api/batches/:id/submit 同样支持 X-API-Key）"
                params={[
                  { name: 'expectedContentVersion', desc: '可选（confirmed=true 时必填）：批次版本号，防止提交前发生并发修改' },
                  { name: 'confirmed', desc: '可选：存在重码/多编码/跳过编码空位/同码链优先级警告时，确认后传 true 二次提交' },
                  { name: 'expectedWarningDigest', desc: 'confirmed=true 时必填：首次提交返回 400 + requiresConfirmation 时的 warningDigest' },
                ]}
                example={`# 无警告时一次提交（建议携带 batch-draft 返回的 contentVersion）
curl -X POST -H "Content-Type: application/json" -H "X-API-Key: kt_xxx" \\
  -d '{"expectedContentVersion":1}' \\
  "/api/v1/batches/<batchId>/submit"

# 若返回 400 且 requiresConfirmation=true，核对 warnings 后回传快照确认提交
curl -X POST -H "Content-Type: application/json" -H "X-API-Key: kt_xxx" \\
  -d '{"confirmed":true,"expectedContentVersion":1,"expectedWarningDigest":"<warningDigest>"}' \\
  "/api/v1/batches/<batchId>/submit"`}
              />

              <Divider />

              <ApiDoc
                method="POST"
                path="/api/v1/batches/:id/withdraw"
                description="撤回当前 API Key 所属用户的已提交批次。成功后批次恢复为草稿，并返回更新后的 batch。"
                params={[
                  { name: 'id', desc: '路径参数，批次 ID。无需请求体。' },
                ]}
                example={`curl -X POST -H "X-API-Key: kt_xxx" \\
  "/api/v1/batches/<batchId>/withdraw"`}
              />

              <Divider />

              <ApiDoc
                method="GET"
                path="/api/v1/infer"
                description="推断词条编码、推荐可用码并返回冲突信息"
                params={[
                  { name: 'word', desc: '词，必填' },
                  { name: 'code', desc: '待校验编码，可选' },
                ]}
                example={`curl -H "X-API-Key: kt_xxx" \\
  "/api/v1/infer?word=咋咋呼呼"`}
              />

              <Divider />

              <div>
                <h3 className="font-semibold mb-2">频率限制</h3>
                <p className="text-sm text-default-500">
                  每个 API Key 限制 <strong>1 次/秒</strong>。超出限制时返回 HTTP 429，
                  响应头 <code className="bg-default-100 px-1 rounded">Retry-After</code> 告知等待秒数。
                </p>
              </div>
            </CardBody>
          </Card>
        </div>
      </div>

      {/* Create Modal */}
      <Modal isOpen={isOpen && !pendingAction} onClose={closeCreate}>
        <ModalContent>
          {createdPlaintext ? (
            <>
              <ModalHeader>API Key 创建成功</ModalHeader>
              <ModalBody>
                <code className="select-all break-all rounded bg-default-100 px-2 py-1 text-sm" translate="no">
                  {createdPlaintext}
                </code>
              </ModalBody>
              <ModalFooter>
                <Button variant="flat" onPress={closeCreate}>关闭</Button>
              </ModalFooter>
            </>
          ) : (
            <>
              <ModalHeader>新建 API Key</ModalHeader>
              <ModalBody>
                <Input
                  label="名称"
                  placeholder="例如：我的脚本"
                  value={newKeyName}
                  onValueChange={setNewKeyName}
                  onKeyDown={(event: React.KeyboardEvent<HTMLInputElement>) => event.key === 'Enter' && handleCreate()}
                  isDisabled={isCreating}
                  autoFocus
                />
              </ModalBody>
              <ModalFooter>
                <Button variant="flat" onPress={closeCreate} isDisabled={isCreating}>取消</Button>
                <Button
                  color="primary"
                  onPress={handleCreate}
                  isLoading={isCreating}
                  isDisabled={isCreating || !newKeyName.trim()}
                >
                  创建
                </Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>

      <Modal isOpen={pendingAction !== null} onClose={() => { if (!isVerifying) closeStepUp() }}>
        <ModalContent>
          <ModalHeader>验证密码</ModalHeader>
          <form onSubmit={verifyPassword}>
            <ModalBody>
              <Input
                label="密码"
                type="password"
                autoComplete="current-password"
                value={password}
                onValueChange={setPassword}
                isDisabled={isVerifying}
                isInvalid={Boolean(passwordError)}
                errorMessage={passwordError ? <span role="alert">{passwordError}</span> : undefined}
                autoFocus
              />
            </ModalBody>
            <ModalFooter>
              <Button type="button" variant="flat" onPress={closeStepUp} isDisabled={isVerifying}>取消</Button>
              <Button type="submit" color="primary" isLoading={isVerifying} isDisabled={isVerifying || !password}>
                确认
              </Button>
            </ModalFooter>
          </form>
        </ModalContent>
      </Modal>
    </main>
  )
}

function ApiKeyValue({ apiKey, runKeyAction }: { apiKey: ApiKey; runKeyAction: (action: KeyAction) => Promise<boolean> }) {
  const [plaintext, setPlaintext] = useState<string | null>(null)
  const [isRevealing, setIsRevealing] = useState(false)
  const valueId = `api-key-value-${apiKey.id}`

  const toggleVisibility = async () => {
    if (plaintext) {
      setPlaintext(null)
      return
    }
    if (!apiKey.enabled || isRevealing) return
    setIsRevealing(true)
    try {
      await runKeyAction(async token => {
        const { plaintextKey } = await requestKeyAction<{ plaintextKey: string }>(`/api/developer/keys/${apiKey.id}`, { method: 'POST' }, token)
        setPlaintext(plaintextKey)
      })
    } finally {
      setIsRevealing(false)
    }
  }

  const copyKey = async () => {
    if (!plaintext) return
    const options = { id: `copy-api-key-${apiKey.id}` }
    try {
      await navigator.clipboard.writeText(plaintext)
      toast.success('已复制 API Key', options)
    } catch {
      toast.error('复制失败，请选中文本后手动复制', options)
    }
  }

  return (
    <div className="flex items-center gap-2">
      <div id={valueId} className="min-w-0">
        {plaintext ? (
          <Button
            type="button"
            size="sm"
            variant="flat"
            className="h-auto min-h-8 min-w-0 max-w-full whitespace-normal px-2 py-1 text-left"
            title="点击复制 API Key"
            onPress={copyKey}
          >
            <code className="select-text break-all font-mono text-xs" translate="no">{plaintext}</code>
            <span className="sr-only">复制完整 API Key</span>
          </Button>
        ) : (
          <code className="rounded bg-default-100 px-2 py-1 font-mono text-xs">***</code>
        )}
      </div>
      <Button
        type="button"
        isIconOnly
        size="sm"
        variant="light"
        className="shrink-0"
        isDisabled={!apiKey.enabled}
        isPending={isRevealing}
        aria-controls={valueId}
        aria-expanded={Boolean(plaintext)}
        aria-label={`${plaintext ? '隐藏' : '显示'} ${apiKey.name} 的 API Key`}
        onPress={toggleVisibility}
      >
        {plaintext ? <IconEyeOff className="size-4" aria-hidden="true" /> : <IconEye className="size-4" aria-hidden="true" />}
      </Button>
    </div>
  )
}

function ApiDoc({
  method, path, description, params, example,
}: {
  method: string
  path: string
  description: string
  params: { name: string; desc: string }[]
  example: string
}) {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Chip size="sm" color="primary" variant="flat">{method}</Chip>
        <code className="text-sm font-mono">{path}</code>
        <span className="text-sm text-default-500">— {description}</span>
      </div>
      <div className="space-y-1 pl-2">
        {params.map((p) => (
          <p key={p.name} className="text-xs text-default-500">
            <code className="bg-default-100 px-1 rounded">{p.name}</code> — {p.desc}
          </p>
        ))}
      </div>
      <pre className="text-xs bg-default-100 rounded-lg p-3 overflow-x-auto">{example}</pre>
    </div>
  )
}
