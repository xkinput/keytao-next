import { describe, expect, it } from 'vitest'
import { coAuthorTrailer, coAuthorTrailers } from './commitTrailer'

const user = {
  id: 42,
  name: 'sample-user',
  nickname: 'Sample User',
  email: 'sample+keytao@example.com',
  recordGithubContribution: true,
}

describe('Co-author trailers', () => {
  it('uses the account email when contribution recording is enabled', () => {
    expect(coAuthorTrailer(user)).toBe('Co-authored-by: Sample User <sample+keytao@example.com>')
  })

  it('uses the sanitized account name for the alias when recording is disabled', () => {
    expect(coAuthorTrailer({ ...user, name: 'sample <姓名>.user_', recordGithubContribution: false }))
      .toBe('Co-authored-by: Sample User <42+sample.user_@users.noreply.keytao.rea.ink>')
  })

  it.each([null, '', 'invalid@example', 'a<>@example.com', 'a@example.com\n', 'a..b@example.com'])('uses an alias for missing or invalid email %j', (email) => {
    expect(coAuthorTrailer({ ...user, email }))
      .toBe('Co-authored-by: Sample User <42+sample-user@users.noreply.keytao.rea.ink>')
  })

  it('removes trailer delimiters and control characters from nicknames', () => {
    expect(coAuthorTrailer({ ...user, nickname: '  Sam<ple>\r\n\t\u0085\u2028 User  ' }))
      .toBe('Co-authored-by: Sample User <sample+keytao@example.com>')
  })

  it('falls back to the sanitized name when nothing remains of the nickname', () => {
    expect(coAuthorTrailer({ ...user, nickname: '<\n> ', name: ' <样例> ', recordGithubContribution: false }))
      .toBe('Co-authored-by: 样例 <42+user@users.noreply.keytao.rea.ink>')
  })

  it('deduplicates by final email, keeping the last display name', () => {
    const optedOut = { ...user, recordGithubContribution: false }
    expect(coAuthorTrailers([user, optedOut, { ...user, nickname: 'Latest' }, optedOut])).toEqual([
      'Co-authored-by: Latest <sample+keytao@example.com>',
      'Co-authored-by: Sample User <42+sample-user@users.noreply.keytao.rea.ink>',
    ])
  })
})
