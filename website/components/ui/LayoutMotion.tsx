'use client'

import { LazyMotion, domMax } from 'framer-motion'

/**
 * The site-wide animation engine (AppProviders) is the light `domAnimation`,
 * which has NO `layout` animations. The two cart lists use `layout` with
 * `AnimatePresence mode="popLayout"` so the remaining lines slide up when one
 * is removed; without the bigger engine they jumped instead (since 21 Nov
 * 2026). Wrap such a list in this: `domMax` then ships only with the pages
 * that use it, not with every page.
 */
export default function LayoutMotion({ children }: { children: React.ReactNode }) {
  return (
    <LazyMotion features={domMax} strict>
      {children}
    </LazyMotion>
  )
}
