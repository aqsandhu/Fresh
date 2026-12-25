// Info pages, blog posts and offers shown on the website and in the app.
// Refusals (400 / 403 / 409) are already shown as a toast by the api layer.
import { api, unwrap } from './api';
import type { ApiResponse } from '@/types';
import type { ArticleKind } from '@/lib/articleBody';
import { IMAGE_LIMITS, shrinkImage } from '@/lib/shrinkImage';

export interface Article {
  id: string;
  /** null = shown in every city. */
  cityId: string | null;
  cityName: string | null;
  kind: ArticleKind;
  language: 'ur' | 'en';
  slug: string;
  title: string;
  summary: string;
  excerpt: string;
  coverUrl: string | null;
  status: 'draft' | 'published';
  publishedAt: string | null;
  offerEndsOn: string | null;
  offerEnded: boolean;
  createdAt: string;
  updatedAt: string;
  canEdit: boolean;
  /** Only when one post is opened, not in the list. */
  body?: string;
}

export interface ArticleInput {
  kind: ArticleKind;
  language: 'ur' | 'en';
  title: string;
  slug: string;
  summary: string;
  body: string;
  coverUrl: string;
  offerEndsOn: string;
  status: 'draft' | 'published';
  /** Super admin, new posts only: '' = every city. */
  cityId?: string;
}

export interface ArticleList {
  items: Article[];
  page: number;
  totalPages: number;
  total: number;
}

type Saved = { article: Article; message: string };
const saved = (r: ApiResponse<Article>): Saved => ({ article: unwrap(r), message: r.message });

export const articleService = {
  list: async (params: { page?: number; limit?: number; kind?: string; status?: string; search?: string }): Promise<ArticleList> => {
    const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v !== undefined));
    const r = await api.get<ApiResponse<Article[]> & { meta?: { page: number; totalPages: number; total: number } }>('/admin/articles', clean);
    return { items: r.data ?? [], page: r.meta?.page ?? 1, totalPages: Math.max(1, r.meta?.totalPages ?? 1), total: r.meta?.total ?? 0 };
  },
  get: async (id: string): Promise<Article> => unwrap(await api.get<ApiResponse<Article>>(`/admin/articles/${id}`)),
  create: async (input: ArticleInput): Promise<Saved> => saved(await api.post<ApiResponse<Article>>('/admin/articles', input)),
  /** `expectedUpdatedAt`: the version that was opened, so nobody overwrites a colleague unseen. */
  update: async (id: string, input: Partial<ArticleInput> & { expectedUpdatedAt?: string }): Promise<Saved> =>
    saved(await api.put<ApiResponse<Article>>(`/admin/articles/${id}`, input)),
  remove: async (id: string): Promise<void> => {
    await api.delete(`/admin/articles/${id}`);
  },
  uploadImage: async (file: File): Promise<string> => {
    const form = new FormData();
    form.append('image', await shrinkImage(file, IMAGE_LIMITS.article));
    return unwrap(await api.postForm<ApiResponse<{ url: string }>>('/admin/articles/images', form)).url;
  },
};
