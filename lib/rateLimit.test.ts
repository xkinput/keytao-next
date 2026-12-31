import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

describe('checkRateLimit', () => {
  let checkRateLimit: typeof import('./rateLimit').checkRateLimit

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.resetModules()
    checkRateLimit = (await import('./rateLimit')).checkRateLimit
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('allows the first request', () => {
    const result = checkRateLimit('key-1')
    expect(result.allowed).toBe(true)
    expect(result.retryAfterMs).toBe(0)
  })

  it('allows 2 requests within the same second', () => {
    expect(checkRateLimit('key-2').allowed).toBe(true)
    expect(checkRateLimit('key-2').allowed).toBe(true)
  })

  it('blocks the 3rd request within the same second', () => {
    checkRateLimit('key-3')
    checkRateLimit('key-3')
    const result = checkRateLimit('key-3')
    expect(result.allowed).toBe(false)
    expect(result.retryAfterMs).toBeGreaterThan(0)
  })

  it('lets a caller allow more requests per second', () => {
    for (let i = 0; i < 10; i++) expect(checkRateLimit('sync', 10).allowed).toBe(true)
    expect(checkRateLimit('sync', 10).allowed).toBe(false)
  })

  it('allows requests again after the window expires', () => {
    checkRateLimit('key-4')
    checkRateLimit('key-4')
    expect(checkRateLimit('key-4').allowed).toBe(false)

    vi.advanceTimersByTime(1000)

    expect(checkRateLimit('key-4').allowed).toBe(true)
  })

  it('removes an idle key when its window expires', () => {
    checkRateLimit('idle-key')
    const deleteEntry = vi.spyOn(Map.prototype, 'delete')

    vi.advanceTimersByTime(999)
    expect(deleteEntry).not.toHaveBeenCalledWith('idle-key')

    vi.advanceTimersByTime(1)
    expect(deleteEntry).toHaveBeenCalledWith('idle-key')
  })

  it('retryAfterMs reflects time until oldest request expires', () => {
    vi.setSystemTime(0)
    checkRateLimit('key-5')
    vi.advanceTimersByTime(300)
    checkRateLimit('key-5')

    // window started at t=0, so oldest expires at t=1000, now is t=300
    const result = checkRateLimit('key-5')
    expect(result.allowed).toBe(false)
    expect(result.retryAfterMs).toBeCloseTo(700, -1)
  })

  it('isolates state between different keys', () => {
    checkRateLimit('key-a')
    checkRateLimit('key-a')
    checkRateLimit('key-a') // blocked

    // different key should still be allowed
    expect(checkRateLimit('key-b').allowed).toBe(true)
  })
})
