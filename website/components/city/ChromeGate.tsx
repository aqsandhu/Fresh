'use client'

import { usePathname } from 'next/navigation'
import { useCityStatus } from '@/context/CityContext'
import { isExemptPath } from './CityGate'

/**
 * Everything around the page — header, footer, drawers, pop-ups — shows the
 * customer's own cart, account and city, which only this browser knows. It is
 * drawn here, in the browser, once the city is known (exactly when it used to
 * appear); `placeholder` holds its place until then so the page below it does
 * not jump.
 */
export default function ChromeGate({ children, placeholder = null }: { children: React.ReactNode; placeholder?: React.ReactNode }) {
  const pathname = usePathname()
  const { selectedCityId, isReady } = useCityStatus()
  if (!isReady) return <>{placeholder}</>
  if (!selectedCityId && !isExemptPath(pathname)) return null
  return <>{children}</>
}
