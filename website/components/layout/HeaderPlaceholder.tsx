'use client'

import { usePathname } from 'next/navigation'
import { hideConsumerChrome } from '@/lib/restaurantChrome'

/**
 * Holds the header's place until the real header is drawn in the browser (it
 * shows the customer's own cart, account and city, so it cannot come from the
 * server). Same bars, same height classes as Header — without it the page
 * content would start at the top and jump down when the header appears.
 */
export default function HeaderPlaceholder() {
  const pathname = usePathname()
  if (hideConsumerChrome(pathname)) return null
  return (
    <div aria-hidden="true" className="sticky top-0 z-50 bg-white shadow-sm">
      <div className="bg-gradient-to-r from-primary-800 via-primary-700 to-primary-800 text-xs py-1.5 sm:py-2">
        <div className="h-4" />
      </div>
      <div className="h-11 lg:h-[52px]" />
    </div>
  )
}
