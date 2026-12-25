import { api, unwrap } from './api';
import type { ApiResponse } from '@/types';

export interface WidgetArticle {
  id: string;
  slug: string;
  title: string;
  kind: string;
  offerEndsOn: string | null;
  /** Customers of this city can open it now. */
  live: boolean;
}

export interface AppWidgetForm {
  enabled: boolean;
  title: string;
  message: string;
  messageUr: string;
  buttonText: string;
  articleId: string | null;
}

export interface AppWidgetSettings extends AppWidgetForm {
  /** null = the general widget (all cities). */
  cityId: string | null;
  cityName: string | null;
  /** false = this city has none of its own and shows the general one. */
  hasOwn: boolean;
  article: WidgetArticle | null;
  /** What customers' phones show now. */
  live: { enabled: boolean; title: string; message: string; messageUr: string; buttonText: string; link: { title: string } | null };
}

const URL = '/admin/site-settings/app-widget';

/** Always the city chosen at the top (the api layer sends it); refusals are toasted there. */
export const appWidgetService = {
  get: async (): Promise<AppWidgetSettings> => unwrap(await api.get<ApiResponse<AppWidgetSettings>>(URL)),
  update: async (form: AppWidgetForm): Promise<AppWidgetSettings> => unwrap(await api.put<ApiResponse<AppWidgetSettings>>(URL, form)),
  /** The city shows the general widget again. */
  reset: async (): Promise<AppWidgetSettings> => unwrap(await api.delete<ApiResponse<AppWidgetSettings>>(URL)),
};
