#!/usr/bin/env node
// Local loopback HTTP server for CI container verification of public/install.sh.
// Serves GET /api/install/linux-package using the same lib/appReleases.ts logic as Next.js.
import http from 'node:http'
import fs from 'node:fs'
import {
  fetchAppReleasesCatalog,
  formatLinuxPackageLine,
  parseLinuxPackageQuery,
  resolveLinuxPackage,
} from '../lib/appReleases.ts'

const args = process.argv.slice(2)
let urlFile = ''
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--url-file' && args[i + 1]) {
    urlFile = args[++i]
  }
}

const catalog = await fetchAppReleasesCatalog()
if (!catalog) {
  console.error('Failed to fetch live app release catalog')
  process.exit(1)
}

const PLAIN_HEADERS = {
  'Content-Type': 'text/plain; charset=utf-8',
  'Cache-Control': 'no-cache',
}

const server = http.createServer((req, res) => {
  const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1')
  if (req.method !== 'GET' || parsedUrl.pathname !== '/api/install/linux-package') {
    res.writeHead(404, PLAIN_HEADERS)
    res.end('')
    return
  }

  const query = parseLinuxPackageQuery(parsedUrl.searchParams)
  if (!query) {
    res.writeHead(400, PLAIN_HEADERS)
    res.end('')
    return
  }

  const resolved = resolveLinuxPackage(catalog, query)
  if (!resolved) {
    res.writeHead(404, PLAIN_HEADERS)
    res.end('')
    return
  }

  res.writeHead(200, PLAIN_HEADERS)
  res.end(formatLinuxPackageLine(resolved))
})

const port = Number(process.env.PORT || 0)
server.listen(port, '127.0.0.1', () => {
  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    console.error('Unexpected listen address')
    process.exit(1)
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`
  if (urlFile) {
    fs.writeFileSync(urlFile, `${baseUrl}\n`, 'utf8')
  }
  console.log(baseUrl)
})
