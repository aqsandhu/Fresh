// Info pages, blog posts and offers published by the office (public reads).
import type { ApiArticleCard, ArticleKind } from '@freshbazar/shared-types'
import { api, withCityParams } from './shared'

export const ARTICLES_PAGE_SIZE = 12

export interface ArticlePage {
  items: ApiArticleCard[]
  page: number
  totalPages: number
  total: number
}

export const articlesApi = {
  /** Newest first: the chosen city's posts and the ones for every city. */
  list: async (params: { kind?: ArticleKind; page?: number; limit?: number }): Promise<ArticlePage> => {
    const response = await api.get('/articles', { params: withCityParams({ limit: ARTICLES_PAGE_SIZE, page: 1, ...params }) })
    const meta = response.data?.meta || {}
    const items = Array.isArray(response.data?.data) ? response.data.data : []
    return { items, page: Number(meta.page) || 1, totalPages: Number(meta.totalPages) || 1, total: Number(meta.total) || items.length }
  },
}
