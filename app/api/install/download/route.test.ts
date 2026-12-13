import { setImmediate } from 'node:timers/promises'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'

vi.mock('@/lib/rateLimit', () => ({
  checkRateLimit: () => ({ allowed: true, retryAfterMs: 0 }),
}))

const githubUrl = 'https://github.com/xkinput/KeyTao/releases/download/v1/keytao.zip'
const giteeUrl = 'https://gitee.com/xkinput/KeyTao/releases/download/v1.4.2/keytao-v1.4.2.zip'
const fetchMock = vi.fn<typeof fetch>()

function downloadRequest(url: string) {
  return new NextRequest(`http://localhost/api/install/download?url=${encodeURIComponent(url)}`)
}

describe('GET /api/install/download', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    fetchMock.mockImplementation(async () => new Response('zip'))
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it.each([
    ['dot segments', githubUrl.replace('/v1/', '/v1/../')],
    ['encoded dot segments', githubUrl.replace('/v1/', '/v1/%2e%2E/')],
    ['different owner', githubUrl.replace('/xkinput/', '/other/')],
    ['HTTP', githubUrl.replace('https:', 'http:')],
    ['userinfo', githubUrl.replace('github.com', 'user:pass@github.com')],
    ['explicit port', githubUrl.replace('github.com', 'github.com:443')],
    ['backslash', githubUrl.replace('/v1/', '/v1\\')],
    ['noncanonical input', ` ${githubUrl}`],
  ])('rejects %s before fetching', async (_reason, url) => {
    expect((await GET(downloadRequest(url))).status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('streams a valid release URL without rewriting it', async () => {
    const response = await GET(downloadRequest(githubUrl))

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Disposition')).toBe('attachment; filename="keytao.zip"')
    expect(await response.text()).toBe('zip')
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0][0]).toBe(githubUrl)
  })

  it.each([
    [githubUrl, 'https://objects.githubusercontent.com/example/keytao.zip'],
    [githubUrl, 'https://release-assets.githubusercontent.com/example/keytao.zip'],
  ])('follows an allowed release redirect from %s to %s', async (url, location) => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }))

    const response = await GET(downloadRequest(url))

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('zip')
    expect(fetchMock.mock.calls.map(([target, init]) => [target, init?.redirect])).toEqual([
      [url, 'manual'],
      [new URL(location, url).toString(), 'manual'],
    ])
  })

  it('follows a redirect while the duplicate response body is still unread', async () => {
    const location = 'https://release-assets.githubusercontent.com/example/keytao.zip'
    const [body, duplicateBody] = new Blob(['Redirecting']).stream().tee()
    fetchMock.mockResolvedValueOnce(new Response(body, { status: 302, headers: { location } }))

    const download = GET(downloadRequest(githubUrl))
    try {
      await setImmediate()
      expect(fetchMock).toHaveBeenCalledTimes(2)
      const response = await download
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('zip')
    } finally {
      await Promise.all([duplicateBody.cancel(), download])
    }
  })

  it('follows both Gitee redirects and streams the attachment', async () => {
    const attachmentPath = '/xkinput/KeyTao/attach_files/3936042/download/keytao-v1.4.2.zip'
    const assetUrl = 'https://foruda.gitee.com/attach_file/example/keytao-v1.4.2.zip'
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: attachmentPath } }))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: assetUrl } }))
      .mockResolvedValueOnce(new Response('zip', { headers: { 'Content-Type': 'application/zip' } }))

    const response = await GET(downloadRequest(giteeUrl))

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('zip')
    expect(fetchMock.mock.calls.map(([target, init]) => [target, init?.redirect])).toEqual([
      [giteeUrl, 'manual'],
      [`https://gitee.com${attachmentPath}`, 'manual'],
      [assetUrl, 'manual'],
    ])
  })

  it('refuses a redirect to an unlisted host before fetching it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchMock.mockResolvedValueOnce(new Response(null, {
      status: 302,
      headers: { location: 'https://example.invalid/keytao.zip' },
    }))

    expect((await GET(downloadRequest(githubUrl))).status).toBe(500)
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.redirect])).toEqual([[githubUrl, 'manual']])
  })
})
