// The customer app's home-screen widget: the general one (super admin with no
// city chosen) and each city's own (its city admin, or the super admin with
// that city chosen). What the phones show is decided in utils/appWidget.ts.

import { Request, Response } from 'express';
import { asyncHandler } from '../../../middleware';
import { successResponse, errorResponse } from '../../../utils/response';
import logger from '../../../utils/logger';
import { resolveCityScope } from '../../../utils/cityScope';
import {
  APP_WIDGET_DEFAULTS,
  fetchPublicAppWidget,
  mergeWidgetInput,
  readStoredWidget,
  readWidgetArticle,
  removeCityWidget,
  saveWidget,
} from '../../../utils/appWidget';

async function widgetView(cityId: string | null, cityName: string | null) {
  const own = await readStoredWidget(cityId);
  const shown = own ?? (cityId ? await readStoredWidget(null) : null) ?? APP_WIDGET_DEFAULTS;
  return {
    ...shown,
    city_id: cityId,
    city_name: cityName,
    /** This city (or "all cities") has a widget of its own saved. */
    has_own: own !== null,
    article: await readWidgetArticle(shown.article_id, cityId),
    live: await fetchPublicAppWidget(cityId),
  };
}

/** GET /api/admin/site-settings/app-widget */
export const getAppWidgetSettings = asyncHandler(async (req: Request, res: Response) => {
  const scope = await resolveCityScope(req);
  successResponse(res, await widgetView(scope.cityId, scope.cityName), 'App widget settings retrieved');
});

/** PUT /api/admin/site-settings/app-widget */
export const updateAppWidgetSettings = asyncHandler(async (req: Request, res: Response) => {
  const scope = await resolveCityScope(req);
  // The general widget shows in every city without its own → super admin only.
  if (!scope.cityId && req.user?.role !== 'super_admin') {
    return errorResponse(res, 'Only the super admin can change the widget for all cities.', 403);
  }
  const { cityId } = scope;
  const now = (await readStoredWidget(cityId)) ?? (cityId ? await readStoredWidget(null) : null) ?? APP_WIDGET_DEFAULTS;
  const next = mergeWidgetInput((req.body ?? {}) as Record<string, unknown>, now);

  if (next.article_id && next.article_id !== now.article_id) {
    const article = await readWidgetArticle(next.article_id, cityId);
    if (!article) return errorResponse(res, 'That post was not found. Choose one from the list.', 400);
    if (!article.live) {
      return errorResponse(res, 'Customers cannot open that post now (a draft, an ended offer, or another city). Publish it first.', 400);
    }
  }
  await saveWidget(next, cityId, req.user?.id);
  logger.info('App widget settings updated', { updatedBy: req.user?.id, cityId });
  successResponse(res, await widgetView(cityId, scope.cityName), 'App widget saved');
});

/** DELETE /api/admin/site-settings/app-widget — this city uses the general widget again. */
export const resetAppWidgetSettings = asyncHandler(async (req: Request, res: Response) => {
  const scope = await resolveCityScope(req);
  if (!scope.cityId) return errorResponse(res, 'Choose a city first. The general widget can be edited, not removed.', 400);
  await removeCityWidget(scope.cityId);
  logger.info('City app widget removed', { by: req.user?.id, cityId: scope.cityId });
  successResponse(res, await widgetView(scope.cityId, scope.cityName), 'This city uses the general widget again');
});
