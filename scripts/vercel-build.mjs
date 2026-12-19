import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const PRISMA_CLI_SEGMENTS = ['node_modules', 'prisma', 'build', 'index.js']
const NEXT_CLI_SEGMENTS = ['node_modules', 'next', 'dist', 'bin', 'next']

/**
 * Only run production database migrations during Vercel cloud production builds.
 * Local builds (including `vercel build --prod`, which does not set CI=1),
 * non-Vercel CI builds, and Vercel preview/development deployments must never
 * apply migrations against the production database.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {boolean}
 */
export function shouldRunProductionMigrations(env = process.env) {
  return env.VERCEL === '1' && env.VERCEL_ENV === 'production' && env.CI === '1'
}

/**
 * Resolve a local JS CLI entrypoint so we can invoke it directly via
 * `process.execPath` without `.cmd` wrappers or `shell: true` across
 * macOS, Linux, and Windows.
 *
 * @param {string} cwd
 * @param {string[]} segments
 * @returns {string}
 */
function resolveCliEntrypoint(cwd, segments) {
  return path.join(cwd, ...segments)
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd: string; env: Record<string, string | undefined>; stdio: 'inherit' }} options
 * @returns {number}
 */
function defaultRunCommand(command, args, options) {
  const result = spawnSync(command, args, options)
  const label = args[0] ? path.basename(args[0]) : path.basename(command)
  if (result.error) {
    console.error(`[build] Failed to execute ${label}:`, result.error.message)
    return 1
  }
  if (typeof result.status === 'number') {
    return result.status
  }
  if (result.signal) {
    console.error(`[build] ${label} terminated by signal ${result.signal}`)
    return 1
  }
  return 1
}

/**
 * @param {{
 *   env?: Record<string, string | undefined>
 *   cwd?: string
 *   nodeExecPath?: string
 *   runCommand?: (command: string, args: string[], options: { cwd: string; env: Record<string, string | undefined>; stdio: 'inherit' }) => number
 *   logger?: Pick<Console, 'log' | 'error'>
 * }} [options]
 * @returns {number}
 */
/**
 * Prefer a direct (non-pooled) Postgres URL for `prisma migrate deploy`, because
 * PgBouncer transaction poolers (such as Neon `-pooler` hosts) can stall or time out
 * on Prisma's session-level `pg_advisory_lock`.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {string | undefined}
 */
export function resolveMigrationDatabaseUrl(env = process.env) {
  const direct = env.DIRECT_URL?.trim() || env.DATABASE_URL_UNPOOLED?.trim()
  if (direct) return direct
  const raw = env.DATABASE_URL?.trim()
  if (!raw) return undefined
  try {
    const parsed = new URL(raw)
    if (parsed.hostname.endsWith('.neon.tech') && parsed.hostname.includes('-pooler.')) {
      parsed.hostname = parsed.hostname.replace('-pooler.', '.')
      return parsed.toString()
    }
  } catch {
    // Keep original DATABASE_URL when not parseable as a standard URL.
  }
  return raw
}

export function runVercelBuild({
  env = process.env,
  cwd = process.cwd(),
  nodeExecPath = process.execPath,
  runCommand = defaultRunCommand,
  logger = console,
} = {}) {
  const spawnOptions = { cwd, env, stdio: /** @type {const} */ ('inherit') }

  if (shouldRunProductionMigrations(env)) {
    if (!env.DATABASE_URL || !env.DATABASE_URL.trim()) {
      logger.error('[build] Missing DATABASE_URL during Vercel production build; aborting before next build.')
      return 1
    }

    const migrationUrl = resolveMigrationDatabaseUrl(env)
    const migrateOptions = migrationUrl && migrationUrl !== env.DATABASE_URL
      ? { ...spawnOptions, env: { ...env, DATABASE_URL: migrationUrl } }
      : spawnOptions

    logger.log('[build] Vercel cloud production build detected; running prisma migrate deploy...')
    const migrateExitCode = runCommand(
      nodeExecPath,
      [resolveCliEntrypoint(cwd, PRISMA_CLI_SEGMENTS), 'migrate', 'deploy'],
      migrateOptions,
    )
    if (migrateExitCode !== 0) {
      logger.error(`[build] prisma migrate deploy failed with exit code ${migrateExitCode}; aborting production build.`)
      return migrateExitCode
    }
  } else {
    logger.log(
      `[build] Skipping prisma migrate deploy (VERCEL=${env.VERCEL ?? 'unset'}, VERCEL_ENV=${env.VERCEL_ENV ?? 'unset'}, CI=${env.CI ?? 'unset'}).`,
    )
  }

  return runCommand(
    nodeExecPath,
    [resolveCliEntrypoint(cwd, NEXT_CLI_SEGMENTS), 'build', '--webpack'],
    spawnOptions,
  )
}

const isDirectExecution = Boolean(process.argv[1])
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isDirectExecution) {
  process.exit(runVercelBuild())
}
