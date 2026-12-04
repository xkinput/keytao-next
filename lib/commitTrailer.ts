type CoAuthor = {
  id: number
  name: string
  nickname?: string | null
  email: string | null
  recordGithubContribution: boolean
}

const emailPattern = /^[^\s@<>()[\]\\,;:"\p{Cc}.]+(?:\.[^\s@<>()[\]\\,;:"\p{Cc}.]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/iu

function sanitizeDisplayName(name: string): string {
  return name.replace(/[<>\p{Cc}\u2028\u2029]/gu, '').trim()
}

export function coAuthorTrailer(user: CoAuthor): string | null {
  const name = sanitizeDisplayName(user.nickname || user.name) || sanitizeDisplayName(user.name)
  if (!name) return null

  const aliasName = user.name.replace(/[^A-Za-z0-9._-]/g, '') || 'user'
  const email = user.recordGithubContribution && user.email && emailPattern.test(user.email)
    ? user.email
    : `${user.id}+${aliasName}@users.noreply.keytao.rea.ink`

  return `Co-authored-by: ${name} <${email}>`
}

export function coAuthorTrailers(users: Iterable<Omit<CoAuthor, 'name'> & { name: string | null }>): string[] {
  const trailers = new Map<string, string>()
  for (const user of users) {
    const trailer = coAuthorTrailer({
      ...user,
      name: user.name ?? '',
      nickname: user.nickname || user.name || 'Anonymous',
    })
    if (trailer) trailers.set(trailer.slice(trailer.lastIndexOf('<') + 1, -1), trailer)
  }
  return [...trailers.values()]
}
