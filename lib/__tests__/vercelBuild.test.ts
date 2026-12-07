import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { runVercelBuild, shouldRunProductionMigrations } from '../../scripts/vercel-build.mjs'

describe('vercel build migration guard', () => {
  const cwd = '/repo'

  it('enables production migrations only when VERCEL=1 and VERCEL_ENV=production', () => {
    expect(shouldRunProductionMigrations({ VERCEL: '1', VERCEL_ENV: 'production' })).toBe(true)
    expect(shouldRunProductionMigrations({ VERCEL: '1', VERCEL_ENV: 'preview' })).toBe(false)
    expect(shouldRunProductionMigrations({ VERCEL: '1', VERCEL_ENV: 'development' })).toBe(false)
    expect(shouldRunProductionMigrations({ VERCEL_ENV: 'production' })).toBe(false)
    expect(shouldRunProductionMigrations({ CI: 'true' })).toBe(false)
    expect(shouldRunProductionMigrations({})).toBe(false)
  })

  it('runs prisma migrate deploy before next build in Vercel production builds', () => {
    const runCommand = vi.fn(() => 0)
    const logger = { log: vi.fn(), error: vi.fn() }
    const env = { VERCEL: '1', VERCEL_ENV: 'production', DATABASE_URL: 'postgresql://placeholder' }

    const exitCode = runVercelBuild({ env, cwd, platform: 'linux', runCommand, logger })

    expect(exitCode).toBe(0)
    expect(runCommand).toHaveBeenCalledTimes(2)
    expect(runCommand).toHaveBeenNthCalledWith(
      1,
      path.join(cwd, 'node_modules', '.bin', 'prisma'),
      ['migrate', 'deploy'],
      { cwd, env, stdio: 'inherit' },
    )
    expect(runCommand).toHaveBeenNthCalledWith(
      2,
      path.join(cwd, 'node_modules', '.bin', 'next'),
      ['build', '--webpack'],
      { cwd, env, stdio: 'inherit' },
    )
    expect(logger.error).not.toHaveBeenCalled()
  })

  it.each([
    ['Vercel preview', { VERCEL: '1', VERCEL_ENV: 'preview', DATABASE_URL: 'postgresql://placeholder' }],
    ['local build', {}],
    ['CI build', { CI: 'true' }],
  ] as const)('skips migrations and runs next build for %s', (_label, env) => {
    const runCommand = vi.fn(() => 0)
    const logger = { log: vi.fn(), error: vi.fn() }

    const exitCode = runVercelBuild({ env, cwd, platform: 'linux', runCommand, logger })

    expect(exitCode).toBe(0)
    expect(runCommand).toHaveBeenCalledTimes(1)
    expect(runCommand).toHaveBeenCalledWith(
      path.join(cwd, 'node_modules', '.bin', 'next'),
      ['build', '--webpack'],
      { cwd, env, stdio: 'inherit' },
    )
    expect(logger.error).not.toHaveBeenCalled()
  })

  it('fails closed without running next build when prisma migrate deploy fails', () => {
    const runCommand = vi.fn(() => 1)
    const logger = { log: vi.fn(), error: vi.fn() }
    const env = { VERCEL: '1', VERCEL_ENV: 'production', DATABASE_URL: 'postgresql://placeholder' }

    const exitCode = runVercelBuild({ env, cwd, platform: 'linux', runCommand, logger })

    expect(exitCode).toBe(1)
    expect(runCommand).toHaveBeenCalledTimes(1)
    expect(runCommand).toHaveBeenCalledWith(
      path.join(cwd, 'node_modules', '.bin', 'prisma'),
      ['migrate', 'deploy'],
      { cwd, env, stdio: 'inherit' },
    )
    expect(logger.error).toHaveBeenCalledWith(
      '[build] prisma migrate deploy failed with exit code 1; aborting production build.',
    )
  })

  it('fails closed without running commands when DATABASE_URL is missing in Vercel production builds', () => {
    const runCommand = vi.fn(() => 0)
    const logger = { log: vi.fn(), error: vi.fn() }
    const env = { VERCEL: '1', VERCEL_ENV: 'production' }

    const exitCode = runVercelBuild({ env, cwd, platform: 'linux', runCommand, logger })

    expect(exitCode).toBe(1)
    expect(runCommand).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith(
      '[build] Missing DATABASE_URL during Vercel production build; aborting before next build.',
    )
  })
})
