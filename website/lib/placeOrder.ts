// One checkout = one order on the website: the browser half of
// packages/shared-types/src/placeOrderOnce.ts (localStorage + our API clients).
import { checkoutLines, type CheckoutReply, type CheckoutStorage } from '@freshbazar/shared-types'
import api from '@/lib/api'

/** Long enough for a slow connection; then the server is asked what became of the order. */
export const ORDER_TIMEOUT_MS = 45_000
export const LOOKUP_TIMEOUT_MS = 8_000

// Read at each call: opening localStorage itself can throw (blocked cookies).
export const browserCheckoutStorage: CheckoutStorage = {
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
  removeItem: (key) => window.localStorage.removeItem(key),
}

type OrderBody = { data?: { data?: unknown } }

/** POST /orders. Any 2xx answer means the order exists. */
export async function sendOrder(body: Record<string, string>): Promise<CheckoutReply> {
  const res: OrderBody = await api.post('/orders', body, { timeout: ORDER_TIMEOUT_MS })
  const data = (res.data?.data || res.data) as Partial<CheckoutReply> & CheckoutReply['order']
  return { ...data, order: data?.order || data }
}

export async function lookupOrder(checkoutId: string): Promise<CheckoutReply | null> {
  const res: OrderBody = await api.get(`/orders/checkout/${checkoutId}`, { timeout: LOOKUP_TIMEOUT_MS })
  const data = res.data?.data as CheckoutReply | undefined
  return data?.order ? data : null
}

export { checkoutLines }
