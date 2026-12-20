// Per-page titles and descriptions. Most pages are client components (which
// cannot export metadata), so each public route gets a tiny server layout that
// uses these helpers. The root layout adds " | Fresh Bazar" to every title.
import type { Metadata } from 'next'
import { ABSOLUTE_API_URL } from './apiBase'
import { DEFAULT_OG_IMAGE } from './siteUrl'

/**
 * Open Graph + Twitter blocks for a page. A page that sets `openGraph` replaces
 * the root layout's whole block (Next merges metadata one level deep), so the
 * site name, locale and share picture have to be repeated here — without them
 * a shared link lost its picture.
 */
export function shareMetadata(
  title: string,
  description: string,
  opts: { path?: string; image?: { url: string; alt?: string } | null; type?: 'website' | 'article' } = {}
): Pick<Metadata, 'openGraph' | 'twitter'> {
  const image = opts.image || DEFAULT_OG_IMAGE
  return {
    openGraph: {
      type: opts.type || 'website',
      siteName: 'Fresh Bazar Pakistan',
      locale: 'en_PK',
      title,
      description,
      ...(opts.path ? { url: opts.path } : {}),
      images: [image],
    },
    twitter: { card: 'summary_large_image', title, description, images: [image.url] },
  }
}

export function staticMetadata(title: string, description: string, opts: { noindex?: boolean; path?: string } = {}): Metadata {
  return {
    title,
    description,
    ...(opts.path ? { alternates: { canonical: opts.path } } : {}),
    ...shareMetadata(title, description, { path: opts.path }),
    ...(opts.noindex ? { robots: { index: false, follow: true } } : {}),
  }
}

/** "Aloo (آلو)" — the Urdu name is added only when there is one and it is not just the English name again. */
export function bilingualName(en: string, ur?: string | null): string {
  const urdu = (ur || '').trim()
  return urdu && urdu.toLowerCase() !== en.trim().toLowerCase() ? `${en} (${urdu})` : en
}

/** One API read for a page's metadata; never throws (a failed read keeps the default title). */
export async function fetchForMetadata<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${ABSOLUTE_API_URL}${path}`, { next: { revalidate: 300 } })
    if (!res.ok) return null
    const json = (await res.json()) as { data?: T }
    return json.data ?? null
  } catch {
    return null
  }
}

/** Plain text for a meta description (no HTML, collapsed spaces, ≤ 160 characters). */
export function metaText(text: string | null | undefined, fallback: string): string {
  const clean = String(text || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  const base = clean || fallback
  return base.length > 160 ? `${base.slice(0, 157).trimEnd()}…` : base
}
