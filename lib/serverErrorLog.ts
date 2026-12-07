const SAFE_ERROR_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
const PRISMA_ERROR_CODE_PATTERN = /^P\d{4}$/
const PG_SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/
const MAX_CAUSE_DEPTH = 4

export interface SafeServerErrorSummary {
  name: string
  code?: string
  sqlState?: string
}

function isStandardErrorCode(value: unknown): value is string {
  return typeof value === 'string'
    && (PRISMA_ERROR_CODE_PATTERN.test(value) || PG_SQLSTATE_PATTERN.test(value))
}

function isPgSqlState(value: unknown): value is string {
  return typeof value === 'string'
    && !PRISMA_ERROR_CODE_PATTERN.test(value)
    && PG_SQLSTATE_PATTERN.test(value)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

/**
 * Extract only allowlisted non-sensitive metadata (error class name and
 * Prisma Pxxxx / PostgreSQL 5-char SQLSTATE codes) so server error logs never
 * leak database credentials, connection strings, SQL fragments, or usernames.
 */
export function summarizeServerError(error: unknown): SafeServerErrorSummary {
  const root = asRecord(error)
  const rawName = typeof root?.name === 'string' ? root.name : ''
  const name = SAFE_ERROR_NAME_PATTERN.test(rawName) ? rawName : 'UnknownError'

  let code: string | undefined
  let sqlState: string | undefined
  const seen = new Set<object>()

  const recordCandidate = (candidate: unknown) => {
    if (!isStandardErrorCode(candidate)) return
    if (!code) {
      code = candidate
    }
    if (!sqlState && isPgSqlState(candidate) && candidate !== code) {
      sqlState = candidate
    }
  }

  let current = root
  for (let depth = 0; current && depth <= MAX_CAUSE_DEPTH; depth += 1) {
    if (seen.has(current)) break
    seen.add(current)

    recordCandidate(current.code)
    recordCandidate(current.originalCode)

    const meta = asRecord(current.meta)
    if (meta) {
      recordCandidate(meta.code)
      const driverAdapterCause = asRecord(asRecord(meta.driverAdapterError)?.cause)
      if (driverAdapterCause) {
        recordCandidate(driverAdapterCause.originalCode)
        recordCandidate(driverAdapterCause.code)
      }
    }

    current = asRecord(current.cause)
  }

  const summary: SafeServerErrorSummary = { name }
  if (code) summary.code = code
  if (sqlState) summary.sqlState = sqlState
  return summary
}
