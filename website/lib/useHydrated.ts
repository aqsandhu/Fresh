import { useSyncExternalStore } from 'react'

const subscribe = () => () => {}

/**
 * False while React is attaching to server-rendered HTML, true afterwards (and
 * true straight away on a page reached by an in-app link).
 *
 * Use it for anything that exists only in this browser — the cart, the
 * wishlist — on a page whose first HTML comes from the server: the first paint
 * must match that HTML exactly, then the browser-only state is shown.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(subscribe, () => true, () => false)
}
