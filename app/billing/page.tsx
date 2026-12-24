import { redirect } from 'next/navigation'

interface BillingRedirectProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export default async function BillingRedirectPage({ searchParams }: BillingRedirectProps) {
  const resolved = await searchParams
  const params = new URLSearchParams()

  for (const [key, value] of Object.entries(resolved)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined) params.append(key, item)
      }
    } else if (value !== undefined) {
      params.set(key, value)
    }
  }

  const query = params.toString()
  redirect(query ? `/ai?${query}` : '/ai')
}
