'use client'

import { useEffect } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useCityStatus } from '@/context/CityContext'

const EXEMPT_PREFIXES = ['/select-city', '/login', '/register']

export function isExemptPath(pathname: string): boolean {
  return EXEMPT_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  )
}

// Pages whose content is sent in the server's HTML (search engines, link
// previews, first paint): the shop window and the info / blog pages. Every other page — cart, checkout,
// account, the portals — is personal and is drawn in the browser as before.
const SERVER_RENDERED_EXACT = ['/', '/products', '/blog']
const SERVER_RENDERED_PREFIXES = ['/product/', '/category/', '/blog/']

export function isServerRenderedPath(pathname: string): boolean {
  return SERVER_RENDERED_EXACT.includes(pathname) || SERVER_RENDERED_PREFIXES.some((p) => pathname.startsWith(p))
}

function Spinner() {
  return (
    <div className="min-h-[50vh] flex items-center justify-center">
      <div className="h-10 w-10 animate-spin rounded-full border-2 border-primary-600 border-t-transparent" />
    </div>
  )
}

/**
 * Nothing that depends on the customer's city is drawn before the city is
 * known. A customer with no city (the list could not be loaded) is sent to the
 * city picker.
 */
export default function CityGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const { selectedCityId, isReady, serverCity } = useCityStatus()

  useEffect(() => {
    if (!isReady) return
    if (isExemptPath(pathname)) return
    if (!selectedCityId) {
      router.replace('/select-city')
    }
  }, [isReady, pathname, selectedCityId, router])

  // The shop window, when the server knew the city list: the page is drawn at
  // once — by the server, and again in the browser straight on that HTML. It
  // can be, because the city is already known there too: the provider was
  // given the same list and remembers the default city before anything loads
  // (see CityProvider), and the first paint describes the server's city.
  if (serverCity && isServerRenderedPath(pathname)) {
    if (isReady && !selectedCityId) return <Spinner />
    return <>{children}</>
  }

  if (!isReady) return <Spinner />
  if (!selectedCityId && !isExemptPath(pathname)) return <Spinner />

  return <>{children}</>
}
