import type { MetadataRoute } from 'next'
import { SITE_URL } from '@/lib/siteUrl'
import { productPathKey, readAllCategories, readAllProducts } from '@/lib/seo/serverCatalog'
import { readAllArticles } from '@/lib/seo/serverArticles'

// Rebuilt at most once an hour, so new products reach Google the same day
// without the sitemap hitting the API on every crawl.
export const revalidate = 3600

// Publicly indexable static routes. Auth- and user-specific pages (cart,
// checkout, profile, orders, login…) are intentionally excluded — they're
// disallowed in robots.ts and have no SEO value.
const STATIC_PATHS: { path: string; changeFrequency: 'daily' | 'weekly' | 'monthly'; priority: number }[] = [
  { path: '', changeFrequency: 'daily', priority: 1 },
  { path: '/products', changeFrequency: 'daily', priority: 0.9 },
  { path: '/atta-chakki', changeFrequency: 'weekly', priority: 0.7 },
  { path: '/blog', changeFrequency: 'daily', priority: 0.6 },
  { path: '/about', changeFrequency: 'monthly', priority: 0.5 },
  { path: '/contact', changeFrequency: 'monthly', priority: 0.5 },
  { path: '/faq', changeFrequency: 'monthly', priority: 0.5 },
  { path: '/help', changeFrequency: 'monthly', priority: 0.4 },
  { path: '/shipping', changeFrequency: 'monthly', priority: 0.4 },
  { path: '/returns', changeFrequency: 'monthly', priority: 0.4 },
  { path: '/franchise', changeFrequency: 'monthly', priority: 0.4 },
  { path: '/work-as-rider', changeFrequency: 'monthly', priority: 0.4 },
  { path: '/privacy', changeFrequency: 'monthly', priority: 0.2 },
  { path: '/terms', changeFrequency: 'monthly', priority: 0.2 },
]

function validDate(value: unknown, fallback: Date): Date {
  const d = value ? new Date(String(value)) : fallback
  return Number.isNaN(d.getTime()) ? fallback : d
}

function httpImage(value: unknown): string | null {
  return typeof value === 'string' && /^https?:\/\//i.test(value) ? value : null
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date()

  const staticEntries: MetadataRoute.Sitemap = STATIC_PATHS.map((p) => ({
    url: `${SITE_URL}${p.path}`,
    lastModified: now,
    changeFrequency: p.changeFrequency,
    priority: p.priority,
  }))

  // The reads return [] when the API cannot be reached, so the sitemap still
  // builds with the static pages.
  const [categories, products, articles] = await Promise.all([readAllCategories(), readAllProducts(), readAllArticles()])

  const categoryEntries: MetadataRoute.Sitemap = categories
    .filter((c) => c?.slug)
    .map((c) => {
      const image = httpImage(c.image_url)
      return {
        url: `${SITE_URL}/category/${encodeURIComponent(String(c.slug))}`,
        lastModified: now,
        changeFrequency: 'daily' as const,
        priority: 0.8,
        ...(image ? { images: [image] } : {}),
      }
    })

  // Product addresses use the readable slug (/product/aloo) — the same address
  // the pages declare as canonical — and carry the product's own "last changed"
  // date and picture (Google Images).
  const productEntries: MetadataRoute.Sitemap = products
    .filter((p) => p?.id)
    .map((p) => {
      const image = httpImage(p.primary_image)
      return {
        url: `${SITE_URL}/product/${productPathKey(p)}`,
        lastModified: validDate(p.updated_at, now),
        changeFrequency: 'daily' as const,
        priority: 0.7,
        ...(image ? { images: [image] } : {}),
      }
    })

  // Info, blog posts and running offers of every city.
  const articleEntries: MetadataRoute.Sitemap = articles.map((a) => {
    const image = httpImage(a.cover_url)
    return {
      url: `${SITE_URL}/blog/${a.slug}`,
      lastModified: validDate(a.updated_at, now),
      changeFrequency: 'weekly' as const,
      priority: 0.6,
      ...(image ? { images: [image] } : {}),
    }
  })

  // Guard against the same address appearing twice (two rows sharing a slug).
  const seen = new Set<string>()
  return [...staticEntries, ...categoryEntries, ...productEntries, ...articleEntries].filter((entry) => {
    if (seen.has(entry.url)) return false
    seen.add(entry.url)
    return true
  })
}
