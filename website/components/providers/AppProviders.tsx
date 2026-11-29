'use client'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ReactQueryDevtools } from '@tanstack/react-query-devtools'
import { useState } from 'react'
import { LazyMotion, domAnimation } from 'framer-motion'
import { CityProvider } from '@/context/CityContext'
import CityGate from '@/components/city/CityGate'
import FloatingCityButton from '@/components/city/FloatingCityButton'
import NotificationProvider from '@/components/providers/NotificationProvider'
import CouponWinPopup from '@/components/coupons/CouponWinPopup'
import VariableWeightNotice from '@/components/products/VariableWeightNotice'
import SavedCartSync from '@/components/providers/SavedCartSync'
import WishlistSync from '@/components/providers/WishlistSync'

// The light animation engine (domAnimation: animate / exit / variants / hover,
// tap, whileInView), loaded WITH the page. It used to arrive in a separate file
// after the page: until it did, every `m.*` element sat in its hidden `initial`
// state — on a slow phone the categories sidebar opened empty, drawers did not
// slide, product cards appeared late (owner's report, 29 Nov 2026). Still far
// lighter than the full `motion` package the site loaded before.

export default function AppProviders({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 5 * 60 * 1000,
            gcTime: 30 * 60 * 1000,
            refetchOnWindowFocus: false,
            retry: 1,
          },
        },
      })
  )

  return (
    <LazyMotion features={domAnimation} strict>
    <QueryClientProvider client={queryClient}>
      <CityProvider>
        <NotificationProvider>
          <CityGate>{children}</CityGate>
          <FloatingCityButton />
          <CouponWinPopup />
          <VariableWeightNotice />
          <SavedCartSync />
          <WishlistSync />
        </NotificationProvider>
      </CityProvider>
      <ReactQueryDevtools initialIsOpen={false} />
    </QueryClientProvider>
    </LazyMotion>
  )
}
