'use client'

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useQueryClient } from '@tanstack/react-query'
import api from '@/lib/api'
import {
  getSelectedCityId,
  getSelectedCityName,
  getStoredCity,
  setSelectedCity as persistCity,
  type StoredCity,
} from '@/lib/cityStorage'
import { useCartStore } from '@/store/cartStore'
import { useHydrated } from '@/lib/useHydrated'

export interface ServiceCity {
  id: string
  name: string
  province: string
}

interface CityContextValue {
  cities: ServiceCity[]
  selectedCity: StoredCity | null
  selectedCityId: string | null
  isLoading: boolean
  isReady: boolean
  setCity: (city: ServiceCity | StoredCity) => void
  reloadCities: () => Promise<ServiceCity[]>
  /**
   * The city the server built the page's first HTML for (the first service
   * city — what a first-time visitor and every search engine is shown). Null
   * when the server could not read the city list.
   */
  serverCity: StoredCity | null
}

const CityContext = createContext<CityContextValue | undefined>(undefined)

async function fetchCities(): Promise<ServiceCity[]> {
  try {
    const res = await api.get('/site-settings/cities')
    const data = res.data?.data || res.data || []
    if (!Array.isArray(data)) return []
    return data.map((c: ServiceCity) => ({
      id: c.id,
      name: c.name,
      province: c.province || '',
    }))
  } catch {
    return []
  }
}

export function CityProvider({ children, initialCities }: { children: ReactNode; initialCities?: ServiceCity[] }) {
  const router = useRouter()
  const pathname = usePathname()
  const queryClient = useQueryClient()
  const switchCartCity = useCartStore((s) => s.switchCity)

  // The list the server already read while building the page (may be a few
  // minutes old). With it the browser knows the city at once instead of
  // waiting for a request; the fresh list is still loaded right after.
  const [serverCities] = useState<ServiceCity[]>(() => (Array.isArray(initialCities) ? initialCities : []))
  const serverCity = useMemo<StoredCity | null>(
    () => (serverCities[0] ? { id: serverCities[0].id, name: serverCities[0].name, province: serverCities[0].province } : null),
    [serverCities]
  )
  // A first-time visitor has no city yet. The shop pages load their lists as
  // soon as they appear (before this provider's own effect runs), so the
  // default city is remembered right here, on the first paint in the browser —
  // otherwise those first requests would go out without a city.
  useState(() => {
    if (typeof window === 'undefined' || !serverCities[0] || getStoredCity()?.id) return null
    persistCity({ id: serverCities[0].id, name: serverCities[0].name, province: serverCities[0].province })
    return null
  })

  const [cities, setCities] = useState<ServiceCity[]>(serverCities)
  const [isLoading, setIsLoading] = useState(true)
  const [isReady, setIsReady] = useState(false)
  const [selectedCity, setSelectedCityState] = useState<StoredCity | null>(null)

  const reloadCities = useCallback(async (): Promise<ServiceCity[]> => {
    setIsLoading(true)
    try {
      const list = await fetchCities()
      setCities(list)
      return list
    } catch {
      setCities([])
      return []
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    // Choose the customer's city from a list of served cities.
    const settle = (list: ServiceCity[]) => {
      const stored = getStoredCity()
      // A remembered city the office has since switched off (no longer in the
      // loaded list) is dropped — it showed an empty shop and checkout failed
      // (I21). An unreachable list (empty) keeps it.
      const storedStillServed = !!stored?.id && (list.length === 0 || list.some((c) => c.id === stored.id))
      if (stored?.id && storedStillServed) {
        setSelectedCityState(stored)
        switchCartCity(stored.id)
      } else if (list.length > 0) {
        // No city chosen yet — this is every first-time visitor and, crucially,
        // every search-engine crawler (which never has one). Default to the
        // first service city so the page renders real content immediately
        // instead of redirecting to /select-city. That redirect was making the
        // entire site un-indexable on Google ("Page with redirect"). Users can
        // still switch cities any time via the city button.
        const fallback = list[0]
        const def: StoredCity = {
          id: fallback.id,
          name: fallback.name,
          province: fallback.province,
        }
        persistCity(def)
        setSelectedCityState(def)
        switchCartCity(def.id)
      }
      setIsReady(true)
    }

    if (serverCities.length > 0) {
      // Known from the server: ready at once. The fresh list follows; if the
      // office has switched the chosen city off meanwhile, move to an active one.
      settle(serverCities)
      reloadCities().then((fresh) => {
        const current = getStoredCity()
        if (fresh.length > 0 && current?.id && !fresh.some((c) => c.id === current.id)) {
          settle(fresh)
          // Lists already loaded for the city that is gone must be read again.
          queryClient.invalidateQueries()
        }
      })
    } else {
      reloadCities().then(settle)
    }
  }, [reloadCities, switchCartCity, serverCities, queryClient])

  const setCity = useCallback(
    (city: ServiceCity | StoredCity) => {
      const next: StoredCity = {
        id: city.id,
        name: city.name,
        province: 'province' in city ? city.province : undefined,
      }
      persistCity(next)
      setSelectedCityState(next)
      switchCartCity(next.id)
      queryClient.invalidateQueries()
      // Stay on the page the customer is reading (its queries are keyed on
      // the city and refetch); only the city picker itself sends them home.
      if (pathname === '/select-city') router.push('/')
    },
    [queryClient, router, switchCartCity, pathname]
  )

  const value = useMemo(
    () => ({
      cities,
      selectedCity,
      selectedCityId: selectedCity?.id ?? getSelectedCityId(),
      isLoading,
      isReady,
      setCity,
      reloadCities,
      serverCity,
    }),
    [cities, selectedCity, isLoading, isReady, setCity, reloadCities, serverCity]
  )

  return <CityContext.Provider value={value}>{children}</CityContext.Provider>
}

export function useCityContext(): CityContextValue {
  const ctx = useContext(CityContext)
  if (!ctx) {
    throw new Error('useCityContext must be used within CityProvider')
  }
  // While React is attaching to server-built HTML, a component must describe
  // the same city the server used (its first paint has to match that HTML
  // exactly); straight after, it gets the customer's own city.
  const hydrated = useHydrated()
  if (hydrated || !ctx.serverCity) return ctx
  return { ...ctx, selectedCity: ctx.serverCity, selectedCityId: ctx.serverCity.id }
}

/** The provider's value as it is, without the first-paint rule above (for the gates). */
export function useCityStatus(): CityContextValue {
  const ctx = useContext(CityContext)
  if (!ctx) {
    throw new Error('useCityStatus must be used within CityProvider')
  }
  return ctx
}

export function useOptionalCityName(): string {
  const ctx = useContext(CityContext)
  const hydrated = useHydrated()
  if (!hydrated && ctx?.serverCity) return ctx.serverCity.name
  return ctx?.selectedCity?.name || getSelectedCityName() || 'Your city'
}
