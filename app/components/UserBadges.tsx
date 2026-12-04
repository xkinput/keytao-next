import { IconHeart, IconShieldCheck } from '@tabler/icons-react'
import { Chip } from '@/lib/heroui-compat'
import { useAPI } from '@/lib/hooks/useSWR'
import type { UserLevelAndBadges } from '@/lib/userBadges'

export function UserBadges() {
  const { data } = useAPI<UserLevelAndBadges>('/api/auth/me', { keepPreviousData: false })

  if (!data?.level) return null

  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <Chip size="sm" variant="flat">Lv{data.level.value} {data.level.name}</Chip>
      {data.badges.map(({ key, name }) => key === 'sponsor' ? (
        <IconHeart key={key} role="img" aria-label={name} className="h-4 w-4 text-pink-400" fill="currentColor" />
      ) : (
        <IconShieldCheck key={key} role="img" aria-label={name} className="h-4 w-4" />
      ))}
    </span>
  )
}
