import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * Only run production database migrations during Vercel production builds.
 * Local builds, CI builds, and Vercel preview/development deployments must
 * never apply migrations against the production database.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {boolean}
 */
export function shouldRunProductionMigrations(env = process.env) {
  return env.VERCEL === '1' && env.VERCEL_ENV === 'production'
}

/**
 * @param {string} name
 * @param {string} cwd
 * @param {NodeJS.Platform} platform
 * @returns {string}
 */
function resolveLocalBin(name, cwd, platform) {
  const suffix = platform === 'win32' ? '.cmd' : ''
  return path.join(cwd, 'node_modules', '.bin', `${name}${suffix}`)
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd: string; env: Record<string, string | undefined>; stdio: 'inherit' }} options
 * @returns {number}
 */
function defaultRunCommand(command, args, options) {
  const result = spawnSync(command, args, options)
  if (result.error) {
    console.error(`[build] Failed to execute ${path.basename(command)}:`, result.error.message)
    return 1
  }
  if (typeof result.status === 'number') {
    return result.status
  }
  if (result.signal) {
    console.error(`[build] ${path.basename(command)} terminated by signal ${result.signal}`)
    return 1
  }
  return 1
}

/**
 * @param {{
 *   env?: Record<string, string | undefined>
 *   cwd?: string
 *   platform?: NodeJS.Platform
 *   runCommand?: (command: string, args: string[], options: { cwd: string; env: Record<string, string | undefined>; stdio: 'inherit' }) => number
 *   logger?: Pick<Console, 'log' | 'error'>
 * }} [options]
 * @returns {number}
 */
export function runVercelBuild({
  env = process.env,
  cwd = process.cwd(),
  platform = process.platform,
  runCommand = defaultRunCommand,
  logger = console,
} = {}) {
  const spawnOptions = { cwd, env, stdio: /** @type {const} */ ('inherit') }

  if (shouldRunProductionMigrations(env)) {
    if (!env.DATABASE_URL || !env.DATABASE_URL.trim()) {
      logger.error('[build] Missing DATABASE_URL during Vercel production build; aborting before next build.')
      return 1
    }

    logger.log('[build] Vercel production build detected; running prisma migrate deploy...')
    const migrateExitCode = runCommand(
      resolveLocalBin('prisma', cwd, platform),
      ['migrate', 'deploy'],
      spawnOptions,
    )
    if (migrateExitCode !== 0) {
      logger.error(`[build] prisma migrate deploy failed with exit code ${migrateExitCode}; aborting production build.`)
      return migrateExitCode
    }
  } else {
    logger.log(`[build] Skipping prisma migrate deploy (VERCEL=${env.VERCEL ?? 'unset'}, VERCEL_ENV=${env.VERCEL_ENV ?? 'unset'}).`)
  }

  return runCommand(
    resolveLocalBin('next', cwd, platform),
    ['build', '--webpack'],
    spawnOptions,
  )
}

const isDirectExecution = Boolean(process.argv[1])
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isDirectExecution) {
  process.exit(runVercelBuild())
}
