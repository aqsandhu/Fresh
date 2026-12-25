import type { ApiArticle, ApiArticleCard, ArticleKind } from '@freshbazar/shared-types';
import apiClient, { handleApiError } from './api';
import { withCityParams } from '@/lib/apiHelpers';

export interface ArticlePage {
  items: ApiArticleCard[];
  page: number;
  totalPages: number;
}

class ArticlesService {
  /** Published info pages, blog posts and running offers of the customer's city and of all cities. */
  async list(params: { kind?: ArticleKind; page?: number; limit?: number } = {}): Promise<ArticlePage> {
    try {
      const res = await apiClient.get('/articles', { params: withCityParams({ ...params }) });
      const meta = res.data?.meta;
      return { items: res.data?.data ?? [], page: meta?.page ?? 1, totalPages: meta?.totalPages ?? 1 };
    } catch (error) {
      throw handleApiError(error);
    }
  }

  /** null = not there (taken down, or a wrong address). */
  async get(slug: string): Promise<ApiArticle | null> {
    try {
      const res = await apiClient.get(`/articles/${encodeURIComponent(slug)}`);
      return res.data?.data ?? null;
    } catch (error) {
      if ((error as { response?: { status?: number } })?.response?.status === 404) return null;
      throw handleApiError(error);
    }
  }
}

export const articlesService = new ArticlesService();
export default articlesService;
