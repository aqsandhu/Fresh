// Server-side reads of the info pages, blog posts and offers the office
// publishes: the first HTML of /blog, each post's page, the home page strip
// and the sitemap. Same rules as serverCatalog: cached, time-limited, and a
// list never throws (no answer = no posts shown).
import type { ApiArticle, ApiArticleCard } from '@freshbazar/shared-types'
import { defaultCityId, read, withCity, type SeoRead } from './serverCatalog'

/** A published, changed or removed post reaches the website within about a minute. */
const ARTICLE_REVALIDATE = 60
export const ARTICLE_SLUG_RE = /^[a-z0-9-]{1,120}$/

/** What the server read for the default city, handed to the browser as its first list. */
export interface ArticlesServerData {
  cityId: string | null
  items: ApiArticleCard[]
  total: number
}

/** The newest posts of the default city (its own + the ones for every city); null when the API could not be asked. */
export async function readArticles(limit: number): Promise<ArticlesServerData | null> {
  const cityId = await defaultCityId()
  const res = await read<ApiArticleCard[]>(withCity(`/articles?page=1&limit=${limit}`, cityId), ARTICLE_REVALIDATE)
  if (res.state !== 'ok' || !Array.isArray(res.data)) return null
  return { cityId, items: res.data, total: Number(res.meta?.total) || res.data.length }
}

export async function readArticle(slug: string): Promise<SeoRead<ApiArticle>> {
  if (!ARTICLE_SLUG_RE.test(slug)) return { state: 'missing', data: null }
  return read<ApiArticle>(`/articles/${slug}`, ARTICLE_REVALIDATE)
}

/** Every published post of every city (sitemap). */
export async function readAllArticles(maxPages = 20): Promise<ApiArticleCard[]> {
  const all: ApiArticleCard[] = []
  for (let page = 1; page <= maxPages; page++) {
    const res = await read<ApiArticleCard[]>(`/articles?all_cities=1&page=${page}&limit=100`, 3600)
    const rows = Array.isArray(res.data) ? res.data.filter((a) => ARTICLE_SLUG_RE.test(a?.slug || '')) : []
    all.push(...rows)
    if (page >= (Number(res.meta?.totalPages) || 1)) break
  }
  return all
}
