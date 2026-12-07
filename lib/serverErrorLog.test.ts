import { describe, expect, it } from 'vitest'
import { summarizeServerError } from './serverErrorLog'

describe('summarizeServerError', () => {
  it('extracts allowlisted error name and Prisma / PostgreSQL codes without leaking messages or credentials', () => {
    const err = Object.assign(
      new Error('password authentication failed for user "prod_admin" at postgres://prod_admin:super_secret_pw@db.internal:5432/keytao'),
      {
        name: 'PrismaClientKnownRequestError',
        code: 'P2010',
        meta: {
          code: '42P01',
          message: 'relation "rate_limit_buckets" does not exist for prod_admin super_secret_pw',
        },
      },
    )

    const summary = summarizeServerError(err)

    expect(summary).toEqual({
      name: 'PrismaClientKnownRequestError',
      code: 'P2010',
      sqlState: '42P01',
    })
    const serialized = JSON.stringify(summary)
    expect(serialized).not.toContain('prod_admin')
    expect(serialized).not.toContain('super_secret_pw')
    expect(serialized).not.toContain('db.internal')
    expect(serialized).not.toContain('password authentication failed')
  })

  it('extracts SQLSTATE from wrapped error.cause and adapter metadata while rejecting non-standard codes and names', () => {
    const rootCause = Object.assign(
      new Error('FATAL: password authentication failed for user "alice_secret"'),
      { code: '28P01' },
    )
    const wrapped = Object.assign(
      new Error('Authentication unavailable: postgres://alice_secret:tok123@host/db', { cause: rootCause }),
      { name: 'AuthInfrastructureError' },
    )

    expect(summarizeServerError(wrapped)).toEqual({
      name: 'AuthInfrastructureError',
      code: '28P01',
    })

    const unsafeShape = Object.assign(
      new Error('secret details'),
      { name: 'Error: user=bob password=xyz', code: 'SECRET_PASSWORD_LEAK' },
    )
    expect(summarizeServerError(unsafeShape)).toEqual({ name: 'UnknownError' })

    expect(summarizeServerError('postgres://user:secret_pass@host/db')).toEqual({ name: 'UnknownError' })
  })

  it('handles circular causes without looping', () => {
    const err: Record<string, unknown> = { name: 'DatabaseError', code: '08006' }
    err.cause = err

    expect(summarizeServerError(err)).toEqual({ name: 'DatabaseError', code: '08006' })
  })
})
