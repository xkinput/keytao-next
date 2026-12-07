import { describe, expect, it } from 'vitest'
import {
  AUTH_INTERNAL_ERROR_MESSAGE,
  AUTH_NETWORK_ERROR_MESSAGE,
  AUTH_SERVICE_UNAVAILABLE_MESSAGE,
  formatAuthErrorMessage,
} from './authErrorMessage'

describe('formatAuthErrorMessage', () => {
  it('prefers specific backend messages for 4xx responses', () => {
    expect(formatAuthErrorMessage({ status: 400, info: { error: '用户名或邮箱已存在' } }, '注册失败'))
      .toBe('用户名或邮箱已存在')
    expect(formatAuthErrorMessage({ status: 429, info: { error: '请求过于频繁' } }, '登录失败'))
      .toBe('请求过于频繁')
    expect(formatAuthErrorMessage({ status: 400, info: {} }, '注册失败'))
      .toBe('注册失败')
  })

  it('surfaces clear service errors for 5xx responses and never falls back to generic action failure', () => {
    expect(formatAuthErrorMessage({ status: 503, info: { error: AUTH_SERVICE_UNAVAILABLE_MESSAGE } }, '注册失败'))
      .toBe(AUTH_SERVICE_UNAVAILABLE_MESSAGE)
    expect(formatAuthErrorMessage({ status: 500, info: { error: AUTH_INTERNAL_ERROR_MESSAGE } }, '登录失败'))
      .toBe(AUTH_INTERNAL_ERROR_MESSAGE)
    expect(formatAuthErrorMessage({ status: 500, info: { error: '系统配置错误，请联系管理员' } }, '注册失败'))
      .toBe('系统配置错误，请联系管理员')
    expect(formatAuthErrorMessage({ status: 503, info: { error: '注册失败' } }, '注册失败'))
      .toBe(AUTH_SERVICE_UNAVAILABLE_MESSAGE)
    expect(formatAuthErrorMessage({ status: 502, info: null }, '登录失败'))
      .toBe(AUTH_SERVICE_UNAVAILABLE_MESSAGE)
  })

  it('returns a network error message when HTTP status is absent', () => {
    expect(formatAuthErrorMessage(new TypeError('Failed to fetch'), '注册失败'))
      .toBe(AUTH_NETWORK_ERROR_MESSAGE)
    expect(formatAuthErrorMessage(new SyntaxError('Unexpected token <'), '登录失败'))
      .toBe(AUTH_NETWORK_ERROR_MESSAGE)
    expect(formatAuthErrorMessage(null, '注册失败'))
      .toBe(AUTH_NETWORK_ERROR_MESSAGE)
  })
})
