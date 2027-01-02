import type { ReactNode } from 'react'
import { MarketInstallProvider } from './_components/MarketInstallProvider'

export default function MarketLayout({
  children,
  modal,
}: {
  children: ReactNode
  modal: ReactNode
}) {
  return (
    <MarketInstallProvider>
      {children}
      {modal}
    </MarketInstallProvider>
  )
}
