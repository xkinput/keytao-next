import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('app/sw.ts API caching rules', () => {
  it('routes all same-origin /api/ requests to NetworkOnly except the three practice endpoints', () => {
    const swSrc = fs.readFileSync(path.resolve(process.cwd(), 'app/sw.ts'), 'utf8')
    expect(swSrc).toContain("'/api/practice/articles'")
    expect(swSrc).toContain("'/api/practice/keytao-config'")
    expect(swSrc).toContain("'/api/practice/scheme-release'")
    expect(swSrc).toContain("url.pathname === '/api' || url.pathname.startsWith('/api/')")
    expect(swSrc).toContain('!PRACTICE_CACHEABLE_API_PATHS.has(url.pathname)')
    expect(swSrc).toContain('runtimeCaching: [...securityBypassRules, ...practiceRuntimeCache, ...defaultCache]')
  })
})
