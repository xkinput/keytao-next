export class RequestBodyTooLargeError extends Error {
  readonly status = 413
}

export class InvalidJsonBodyError extends Error {
  readonly status = 400
}

export class RequestBodyTimeoutError extends Error {
  readonly status = 408
}

export class RequestBodyAbortedError extends Error {
  readonly status = 499
}

export interface ReadLimitedBytesOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

export async function readLimitedBytes(
  request: Request,
  maxBytes: number,
  options?: ReadLimitedBytesOptions,
): Promise<Buffer> {
  const signal = options?.signal
  if (signal?.aborted) {
    throw new RequestBodyAbortedError('请求已取消')
  }

  const declaredLength = request.headers.get('content-length')
  if (declaredLength !== null) {
    const parsed = Number(declaredLength)
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > maxBytes) {
      throw new RequestBodyTooLargeError('请求体过大')
    }
  }

  const reader = request.body?.getReader()
  if (!reader) throw new InvalidJsonBodyError('请求格式错误')

  const chunks: Uint8Array[] = []
  let total = 0
  let deadline: number | undefined
  let timedOut = false
  let aborted = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const racers: Array<Promise<never>> = []

  if (options?.timeoutMs !== undefined) {
    const boundedTimeoutMs = Math.max(1, options.timeoutMs)
    deadline = Date.now() + boundedTimeoutMs
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true
        reject(new RequestBodyTimeoutError('上传超时，请重试'))
        void reader.cancel().catch(() => undefined)
      }, boundedTimeoutMs)
    })
    timeoutPromise.catch(() => undefined)
    racers.push(timeoutPromise)
  }

  if (signal !== undefined) {
    const abortPromise = new Promise<never>((_resolve, reject) => {
      onAbort = () => {
        aborted = true
        reject(new RequestBodyAbortedError('请求已取消'))
        void reader.cancel().catch(() => undefined)
      }
      if (signal.aborted) {
        onAbort()
      } else {
        signal.addEventListener('abort', onAbort, { once: true })
      }
    })
    abortPromise.catch(() => undefined)
    racers.push(abortPromise)
  }

  try {
    while (true) {
      if (aborted || signal?.aborted) {
        throw new RequestBodyAbortedError('请求已取消')
      }
      if (timedOut || (deadline !== undefined && Date.now() > deadline)) {
        timedOut = true
        void reader.cancel().catch(() => undefined)
        throw new RequestBodyTimeoutError('上传超时，请重试')
      }

      let result: ReadableStreamReadResult<Uint8Array>
      if (racers.length === 0) {
        result = await reader.read()
      } else {
        const readPromise = reader.read()
        readPromise.catch(() => undefined)
        result = await Promise.race([readPromise, ...racers])
      }

      if (aborted || signal?.aborted) {
        throw new RequestBodyAbortedError('请求已取消')
      }
      if (timedOut) {
        throw new RequestBodyTimeoutError('上传超时，请重试')
      }
      if (result.done) break
      total += result.value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new RequestBodyTooLargeError('请求体过大')
      }
      chunks.push(result.value)
    }
  } catch (error) {
    chunks.length = 0
    if (
      error instanceof RequestBodyTooLargeError ||
      error instanceof RequestBodyTimeoutError ||
      error instanceof RequestBodyAbortedError
    ) {
      throw error
    }
    if (signal !== undefined && (signal.aborted || (error instanceof Error && error.name === 'AbortError'))) {
      throw new RequestBodyAbortedError('请求已取消')
    }
    throw error
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (signal && onAbort) signal.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }

  const bytes = Buffer.allocUnsafe(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

export async function readLimitedText(
  request: Request,
  maxBytes: number
): Promise<string> {
  const bytes = await readLimitedBytes(request, maxBytes)
  return new TextDecoder().decode(bytes)
}

export async function readLimitedJson(request: Request, maxBytes: number): Promise<unknown> {
  const text = await readLimitedText(request, maxBytes)
  try {
    return JSON.parse(text)
  } catch {
    throw new InvalidJsonBodyError('请求格式错误')
  }
}
