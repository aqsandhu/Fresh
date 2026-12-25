// Server-side reads of the public catalogue, used only for what search engines
// and link previews need: page metadata, structured data (JSON-LD), the first
// HTML of product / category pages, the sitemap and the product feed.
//
// The shop itself still loads its data in the browser (prices and stock are
// per city and change during the day). These reads never throw and are cached
// for a few minutes, so a slow or sleeping API can never break a page — the
// page simply renders the way it did before, without the server copy.
import type { ApiCategoryRow, ApiProductRow } from '@freshbazar/shared-types'
import { ABSOLUTE_API_URL } from '@/lib/apiBase'

const REVALIDATE_SECONDS = 300
// One read may take this long at most. The API host sleeps when idle and then
// needs half a minute to wake: without a limit a page (or the whole build)
// would wait for it. A read that runs out of time counts as "could not ask" —
// the page is sent without the server copy and loads in the browser as before.
const READ_TIMEOUT_MS = 3500
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** A product row plus the detail-only columns the listing type does not carry. */
export type SeoProductRow = ApiProductRow & {
  slug?: string | null
  sku?: string | null
  category_name?: string | null
  category_slug?: string | null
  meta_title?: string | null
  meta_description?: string | null
  short_description?: string | null
  description_en?: string | null
  images?: string[] | null
  rating_average?: string | number | null
  review_count?: string | number | null
  updated_at?: string | null
}

export type SeoCategoryRow = ApiCategoryRow & {
  slug?: string | null
  description_en?: string | null
  meta_title?: string | null
  meta_description?: string | null
  image_url?: string | null
  subcategories?: ApiCategoryRow[]
}

export interface SeoRead<T> {
  /** 'ok' = found, 'missing' = the API said 404, 'unknown' = could not ask (keep the page as it was). */
  state: 'ok' | 'missing' | 'unknown'
  data: T | null
  meta?: { page?: number; limit?: number; total?: number; totalPages?: number }
}

export async function read<T>(path: string, revalidate = REVALIDATE_SECONDS): Promise<SeoRead<T>> {
  try {
    const res = await fetch(`${ABSOLUTE_API_URL}${path}`, {
      next: { revalidate },
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    })
    if (res.status === 404) return { state: 'missing', data: null }
    if (!res.ok) return { state: 'unknown', data: null }
    const json = (await res.json()) as { data?: T; meta?: SeoRead<T>['meta'] }
    if (json.data === undefined || json.data === null) return { state: 'unknown', data: null }
    return { state: 'ok', data: json.data, meta: json.meta }
  } catch {
    return { state: 'unknown', data: null }
  }
}

export function withCity(path: string, cityId: string | null): string {
  if (!cityId) return path
  return `${path}${path.includes('?') ? '&' : '?'}city_id=${encodeURIComponent(cityId)}`
}

/**
 * The city a first-time visitor — and every search-engine crawler — lands in:
 * the first service city, exactly like the browser does (CityContext). Using
 * the same city on the server keeps the first HTML identical to what the page
 * then loads, instead of showing another city's price for a moment.
 */
export async function defaultCityId(): Promise<string | null> {
  const cities = await read<{ id?: string }[]>('/site-settings/cities', 600)
  const first = Array.isArray(cities.data) ? cities.data[0] : null
  return first?.id || null
}

/** The active service cities, in the order the browser lists them (first = default). */
export async function readCities(): Promise<{ id: string; name: string; province: string }[]> {
  const res = await read<{ id?: string; name?: string; province?: string }[]>('/site-settings/cities', 600)
  if (!Array.isArray(res.data)) return []
  return res.data
    .filter((c): c is { id: string; name: string; province?: string } => Boolean(c?.id && c?.name))
    .map((c) => ({ id: c.id, name: c.name, province: c.province || '' }))
}

/** One product by id or slug. Tries the default city first, then any city. */
export async function readProduct(idOrSlug: string): Promise<SeoRead<SeoProductRow>> {
  const key = encodeURIComponent(idOrSlug)
  const path = UUID_RE.test(idOrSlug) ? `/products/${key}` : `/products/slug/${key}`
  const cityId = await defaultCityId()
  if (cityId) {
    const inCity = await read<SeoProductRow>(withCity(path, cityId))
    if (inCity.state !== 'missing') return inCity
  }
  return read<SeoProductRow>(path)
}

/** One category by slug. Tries the default city first, then any city. */
export async function readCategory(slug: string): Promise<SeoRead<SeoCategoryRow>> {
  const path = `/categories/${encodeURIComponent(slug)}`
  const cityId = await defaultCityId()
  if (cityId) {
    const inCity = await read<SeoCategoryRow>(withCity(path, cityId))
    if (inCity.state !== 'missing') return inCity
  }
  return read<SeoCategoryRow>(path)
}

/** First page of a category's products, in the listing's default order (A → Z). */
export async function readCategoryProducts(categoryId: string, limit: number): Promise<SeoRead<SeoProductRow[]>> {
  const cityId = await defaultCityId()
  const path = `/products?category=${encodeURIComponent(categoryId)}&page=1&limit=${limit}&sortBy=name_en&sortOrder=asc`
  return read<SeoProductRow[]>(withCity(path, cityId))
}

/** What the home page shows first: the default city's categories and first featured batch. */
export async function readHomeCatalog(featuredLimit: number): Promise<{
  cityId: string | null
  categories: SeoCategoryRow[]
  featured: SeoRead<SeoProductRow[]>
}> {
  const cityId = await defaultCityId()
  const [categories, featured] = await Promise.all([
    read<SeoCategoryRow[]>(withCity('/categories', cityId)),
    read<SeoProductRow[]>(withCity(`/products/featured/list?page=1&limit=${featuredLimit}`, cityId)),
  ])
  return { cityId, categories: Array.isArray(categories.data) ? categories.data : [], featured }
}

/** Every active category of the default city (all cities when there is none). */
export async function readAllCategories(): Promise<SeoCategoryRow[]> {
  const cityId = await defaultCityId()
  const res = await read<SeoCategoryRow[]>(withCity('/categories', cityId), 3600)
  return Array.isArray(res.data) ? res.data : []
}

/**
 * Every active product of the default city. The API gives at most 100 rows a
 * page, so this walks the pages (the old sitemap asked for "limit=1000" and
 * silently stopped at the first 100 products).
 */
export async function readAllProducts(maxPages = 50): Promise<SeoProductRow[]> {
  const cityId = await defaultCityId()
  const all: SeoProductRow[] = []
  for (let page = 1; page <= maxPages; page++) {
    const res = await read<SeoProductRow[]>(
      withCity(`/products?page=${page}&limit=100&sortBy=created_at&sortOrder=asc`, cityId),
      3600
    )
    const rows = Array.isArray(res.data) ? res.data : []
    all.push(...rows)
    const totalPages = Number(res.meta?.totalPages) || 1
    if (rows.length === 0 || page >= totalPages) break
  }
  return all
}

/** The address segment for a product: its slug when it has one, else its id. */
export function productPathKey(p: { slug?: string | null; id: string }): string {
  const slug = (p.slug || '').trim()
  return slug ? encodeURIComponent(slug) : p.id
}
