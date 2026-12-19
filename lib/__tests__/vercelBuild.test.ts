import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { runVercelBuild, shouldRunProductionMigrations } from '../../scripts/vercel-build.mjs'

describe('vercel build migration guard', () => {
  const cwd = '/repo'
  const prismaEntrypoint = path.join(cwd, 'node_modules', 'prisma', 'build', 'index.js')
  const nextEntrypoint = path.join(cwd, 'node_modules', 'next', 'dist', 'bin', 'next')

  it('enables production migrations only when VERCEL=1, VERCEL_ENV=production, and CI=1', () => {
    expect(shouldRunProductionMigrations({ VERCEL: '1', VERCEL_ENV: 'production', CI: '1' })).toBe(true)
    expect(shouldRunProductionMigrations({ VERCEL: '1', VERCEL_ENV: 'production' })).toBe(false)
    expect(shouldRunProductionMigrations({ VERCEL: '1', VERCEL_ENV: 'production', CI: 'true' })).toBe(false)
    expect(shouldRunProductionMigrations({ VERCEL: '1', VERCEL_ENV: 'preview', CI: '1' })).toBe(false)
    expect(shouldRunProductionMigrations({ VERCEL: '1', VERCEL_ENV: 'development', CI: '1' })).toBe(false)
    expect(shouldRunProductionMigrations({ VERCEL_ENV: 'production', CI: '1' })).toBe(false)
    expect(shouldRunProductionMigrations({ CI: '1' })).toBe(false)
    expect(shouldRunProductionMigrations({})).toBe(false)
  })

  it('runs prisma migrate deploy before next build via process.execPath in Vercel cloud production builds', () => {
    const runCommand = vi.fn(() => 0)
    const logger = { log: vi.fn(), error: vi.fn() }
    const env = { VERCEL: '1', VERCEL_ENV: 'production', CI: '1', DATABASE_URL: 'postgresql://placeholder' }

    const exitCode = runVercelBuild({ env, cwd, runCommand, logger })

    expect(exitCode).toBe(0)
    expect(runCommand).toHaveBeenCalledTimes(2)
    expect(runCommand).toHaveBeenNthCalledWith(
      1,
      process.execPath,
      [prismaEntrypoint, 'migrate', 'deploy'],
      { cwd, env, stdio: 'inherit' },
    )
    expect(runCommand).toHaveBeenNthCalledWith(
      2,
      process.execPath,
      [nextEntrypoint, 'build', '--webpack'],
      { cwd, env, stdio: 'inherit' },
    )
    expect(logger.error).not.toHaveBeenCalled()
  })

  it.each([
    ['local vercel build --prod without CI=1', { VERCEL: '1', VERCEL_ENV: 'production', DATABASE_URL: 'postgresql://placeholder' }],
    ['Vercel preview', { VERCEL: '1', VERCEL_ENV: 'preview', CI: '1', DATABASE_URL: 'postgresql://placeholder' }],
    ['local build', {}],
    ['non-Vercel CI build', { CI: '1' }],
  ] as const)('skips migrations and runs next build via process.execPath for %s', (_label, env) => {
    const runCommand = vi.fn(() => 0)
    const logger = { log: vi.fn(), error: vi.fn() }

    const exitCode = runVercelBuild({ env, cwd, runCommand, logger })

    expect(exitCode).toBe(0)
    expect(runCommand).toHaveBeenCalledTimes(1)
    expect(runCommand).toHaveBeenCalledWith(
      process.execPath,
      [nextEntrypoint, 'build', '--webpack'],
      { cwd, env, stdio: 'inherit' },
    )
    expect(logger.error).not.toHaveBeenCalled()
  })

  it('fails closed without running next build when prisma migrate deploy fails', () => {
    const runCommand = vi.fn(() => 1)
    const logger = { log: vi.fn(), error: vi.fn() }
    const env = { VERCEL: '1', VERCEL_ENV: 'production', CI: '1', DATABASE_URL: 'postgresql://placeholder' }

    const exitCode = runVercelBuild({ env, cwd, runCommand, logger })

    expect(exitCode).toBe(1)
    expect(runCommand).toHaveBeenCalledTimes(1)
    expect(runCommand).toHaveBeenCalledWith(
      process.execPath,
      [prismaEntrypoint, 'migrate', 'deploy'],
      { cwd, env, stdio: 'inherit' },
    )
    expect(logger.error).toHaveBeenCalledWith(
      '[build] prisma migrate deploy failed with exit code 1; aborting production build.',
    )
  })

  it('fails closed without running commands when DATABASE_URL is missing in Vercel cloud production builds', () => {
    const runCommand = vi.fn(() => 0)
    const logger = { log: vi.fn(), error: vi.fn() }
    const env = { VERCEL: '1', VERCEL_ENV: 'production', CI: '1' }

    const exitCode = runVercelBuild({ env, cwd, runCommand, logger })

    expect(exitCode).toBe(1)
    expect(runCommand).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith(
      '[build] Missing DATABASE_URL during Vercel production build; aborting before next build.',
    )
  })

  it('uses Neon direct (non-pooler) host for prisma migrate deploy while keeping pooled DATABASE_URL for next build', () => {
    const runCommand = vi.fn(() => 0)
    const logger = { log: vi.fn(), error: vi.fn() }
    const pooled = 'postgresql://user:pw@ep-blue-meadow-pooler.c-4.us-east-1.aws.neon.tech/keytao?sslmode=require'
    const direct = 'postgresql://user:pw@ep-blue-meadow.c-4.us-east-1.aws.neon.tech/keytao?sslmode=require'
    const env = { VERCEL: '1', VERCEL_ENV: 'production', CI: '1', DATABASE_URL: pooled }

    expect(runVercelBuild({ env, cwd, runCommand, logger })).toBe(0)
    expect(runCommand).toHaveBeenNthCalledWith(
      1,
      process.execPath,
      [prismaEntrypoint, 'migrate', 'deploy'],
      { cwd, env: { ...env, DATABASE_URL: direct }, stdio: 'inherit' },
    )
    expect(runCommand).toHaveBeenNthCalledWith(
      2,
      process.execPath,
      [nextEntrypoint, 'build', '--webpack'],
      { cwd, env, stdio: 'inherit' },
    )
  })
})
