import { isMarketKey, verifyToken, type FileToken } from './token'

export interface ObjectMetadata {
  size: number
  checksums: { sha256?: ArrayBuffer }
}

export interface R2BucketBinding {
  head(key: string): Promise<ObjectMetadata | null>
  get(key: string): Promise<(ObjectMetadata & { body: ReadableStream<Uint8Array> }) | null>
  put(key: string, body: ReadableStream<Uint8Array>, options: {
    sha256: string
    httpMetadata: { contentType: string }
    onlyIf?: { etagDoesNotMatch: string }
  }): Promise<ObjectMetadata | null>
  delete(key: string): Promise<void>
}

export interface Env {
  FILES_SIGNING_SECRET: string
  BUCKET: R2BucketBinding
  CDN?: R2BucketBinding
}

const routes: Record<string, { method: string; op: FileToken['op'] }> = {
  '/u': { method: 'PUT', op: 'put' },
  '/d': { method: 'GET', op: 'get' },
  '/internal/head': { method: 'POST', op: 'head' },
  '/internal/delete': { method: 'POST', op: 'delete' },
  '/internal/publish': { method: 'POST', op: 'publish' },
  '/internal/unpublish': { method: 'POST', op: 'unpublish' },
}

function contentTypeForKey(key: string): string {
  if (key.endsWith('.json')) return 'application/json; charset=utf-8'
  if (key.endsWith('.jpg')) return 'image/jpeg'
  if (key.endsWith('.png')) return 'image/png'
  return 'application/zip'
}

function sha256Hex(checksums: { sha256?: ArrayBuffer }): string | null {
  if (!checksums.sha256 || checksums.sha256.byteLength !== 32) return null
  return Array.from(new Uint8Array(checksums.sha256), byte => byte.toString(16).padStart(2, '0')).join('')
}

function contentDisposition(filename: string) {
  const safe = filename.replace(/[\u0000-\u001f\u007f]/g, '')
  const fallback = safe.replace(/[^\x20-\x7e]|["\\]/g, '_')
  const encoded = encodeURIComponent(safe).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

async function publishObject(key: string, bucket: R2BucketBinding, cdn: R2BucketBinding): Promise<Response> {
  if (await cdn.head(key)) {
    return new Response(null, { status: 204 })
  }
  const source = await bucket.get(key)
  if (!source) return new Response('Not found', { status: 404 })
  const sha256 = sha256Hex(source.checksums)
  if (!sha256) {
    await source.body.cancel().catch(() => {})
    return new Response('Missing object checksum', { status: 502 })
  }
  const written = await cdn.put(key, source.body, {
    sha256,
    httpMetadata: { contentType: contentTypeForKey(key) },
    onlyIf: { etagDoesNotMatch: '*' },
  })
  if (!written && !(await cdn.head(key))) {
    return new Response('Object copy failed', { status: 502 })
  }
  // Keep the master copy in private BUCKET until delete (GC).
  return new Response(null, { status: 204 })
}

async function unpublishObject(key: string, bucket: R2BucketBinding, cdn: R2BucketBinding): Promise<Response> {
  if (!(await bucket.head(key))) {
    // Recover master copy from CDN if a legacy object exists only in CDN.
    const source = await cdn.get(key)
    if (!source) return new Response('Not found', { status: 404 })
    const sha256 = sha256Hex(source.checksums)
    if (!sha256) {
      await source.body.cancel().catch(() => {})
      return new Response('Missing object checksum', { status: 502 })
    }
    const written = await bucket.put(key, source.body, {
      sha256,
      httpMetadata: { contentType: contentTypeForKey(key) },
      onlyIf: { etagDoesNotMatch: '*' },
    })
    if (!written && !(await bucket.head(key))) {
      return new Response('Object copy failed', { status: 502 })
    }
  }
  await cdn.delete(key)
  return new Response(null, { status: 204 })
}

async function handleRequest(request: Request, env: Env): Promise<Response> {
  const match = /^(\/u|\/d|\/internal\/head|\/internal\/delete|\/internal\/publish|\/internal\/unpublish)\/([^/]+)$/.exec(new URL(request.url).pathname)
  if (!match || request.method !== routes[match[1]].method) return new Response('Not found', { status: 404 })
  if (!env.FILES_SIGNING_SECRET?.trim()) return new Response('Storage is not configured', { status: 503 })
  const token = await verifyToken(match[2], env.FILES_SIGNING_SECRET, routes[match[1]].op)
  if (!token) return new Response('Forbidden', { status: 403 })

  switch (token.op) {
    case 'put': {
      const length = request.headers.get('Content-Length')
      if (!length || !/^\d+$/.test(length) || Number(length) !== token.size || request.headers.has('Transfer-Encoding')) {
        return new Response('Invalid Content-Length', { status: 400 })
      }
      if (!request.body) return new Response('Missing body', { status: 400 })
      if (await env.BUCKET.head(token.key)) return new Response('Object already exists', { status: 409 })
      if (isMarketKey(token.key)) {
        if (!env.CDN) return new Response('Storage is not configured', { status: 503 })
        if (await env.CDN.head(token.key)) return new Response('Object already exists', { status: 409 })
      }
      const object = await env.BUCKET.put(token.key, request.body, {
        sha256: token.sha256, httpMetadata: { contentType: contentTypeForKey(token.key) },
        onlyIf: { etagDoesNotMatch: '*' },
      })
      if (!object) return new Response('Object already exists', { status: 409 })
      return new Response(null, { status: 201 })
    }
    case 'get': {
      const object = await env.BUCKET.get(token.key)
      if (!object) return new Response('Not found', { status: 404 })
      const disposition = token.key.startsWith('market/pictures/')
        ? 'inline'
        : contentDisposition(token.filename)
      return new Response(object.body, { headers: {
        'Content-Type': contentTypeForKey(token.key),
        'Content-Length': String(object.size),
        'Content-Disposition': disposition,
      } })
    }
    case 'head': {
      let object = await env.BUCKET.head(token.key)
      if (!object && isMarketKey(token.key)) {
        if (!env.CDN) return new Response('Storage is not configured', { status: 503 })
        object = await env.CDN.head(token.key)
      }
      if (!object) return new Response('Not found', { status: 404 })
      const sha256 = sha256Hex(object.checksums)
      if (!sha256) return new Response('Missing object checksum', { status: 502 })
      return Response.json({ size: object.size, sha256 })
    }
    case 'publish': {
      if (!env.CDN) return new Response('Storage is not configured', { status: 503 })
      return await publishObject(token.key, env.BUCKET, env.CDN)
    }
    case 'unpublish': {
      if (!env.CDN) return new Response('Storage is not configured', { status: 503 })
      return await unpublishObject(token.key, env.BUCKET, env.CDN)
    }
    case 'delete':
      if (isMarketKey(token.key)) {
        if (!env.CDN) return new Response('Storage is not configured', { status: 503 })
        await Promise.all([env.BUCKET.delete(token.key), env.CDN.delete(token.key)])
      } else {
        await env.BUCKET.delete(token.key)
      }
      return new Response(null, { status: 204 })
  }
}

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    let response: Response
    try {
      response = await handleRequest(request, env)
    } catch {
      response = new Response('Storage request failed', { status: 502 })
    }
    response.headers.set('Cache-Control', 'private, no-store')
    response.headers.set('X-Content-Type-Options', 'nosniff')
    return response
  },
}

export default worker

