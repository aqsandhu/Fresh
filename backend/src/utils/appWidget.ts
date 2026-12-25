// ============================================================================
// HOME-SCREEN WIDGET of the customer app (Android).
//
// Each city can have its own widget; a city without one shows the general one,
// and with neither the plain brand text below. A widget may point at an info
// page, blog post or offer: tapping it opens that page in the app. When the
// post is taken down or the offer's last day has passed, the widget must stop
// advertising it — so that whole widget is skipped and the next one is shown.
//
// Kept in site_settings (app_widget_*), general rows with city_id NULL. A
// city's rows are used as a set: its text is never mixed with the general link.
// ============================================================================

import { query } from '../config/database';
import { articleVisibleSql, cleanText, offerEndedSql } from './articles';
import { isMissingTable } from './dbErrors';
import { hasSiteSettingsCityColumn, upsertKeyedSetting } from './siteSettings';
import { isValidUUID } from './validators';

export const APP_WIDGET_KEYS = {
  enabled: 'app_widget_enabled',
  title: 'app_widget_title',
  message: 'app_widget_message',
  messageUr: 'app_widget_message_ur',
  buttonText: 'app_widget_button_text',
  articleId: 'app_widget_article_id',
} as const;

export const APP_WIDGET_LIMITS = { title: 60, message: 140, messageUr: 140, buttonText: 24 } as const;

export interface AppWidgetSettings {
  enabled: boolean;
  title: string;
  message: string;
  message_ur: string;
  button_text: string;
  article_id: string | null;
}

/** No price or offer here: this shows in every city, whatever its delivery terms are. */
export const APP_WIDGET_DEFAULTS: AppWidgetSettings = {
  enabled: true,
  title: 'Fresh Bazar',
  message: 'Taza sabzi aur phal, aap ke ghar tak',
  message_ur: 'تازہ سبزیاں اور پھل، آپ کے دروازے پر',
  button_text: '',
  article_id: null,
};

export interface WidgetArticle {
  id: string;
  slug: string;
  title: string;
  kind: string;
  offer_ends_on: string | null;
  live: boolean;
}

/** What is stored for a city (or, with null, for all cities); null when nothing is. */
export async function readStoredWidget(cityId: string | null): Promise<AppWidgetSettings | null> {
  const perCity = await hasSiteSettingsCityColumn();
  if (cityId && !perCity) return null;
  const r = await query(
    `SELECT key, value FROM site_settings
      WHERE key = ANY($1::text[]) ${perCity ? `AND city_id ${cityId ? '= $2' : 'IS NULL'}` : ''}`,
    cityId ? [Object.values(APP_WIDGET_KEYS), cityId] : [Object.values(APP_WIDGET_KEYS)]
  );
  if (r.rows.length === 0) return null;
  const map = Object.fromEntries((r.rows as { key: string; value: string }[]).map((x) => [x.key, x.value || '']));
  return {
    enabled: map[APP_WIDGET_KEYS.enabled] !== 'false',
    title: map[APP_WIDGET_KEYS.title] || APP_WIDGET_DEFAULTS.title,
    message: map[APP_WIDGET_KEYS.message] || '',
    message_ur: map[APP_WIDGET_KEYS.messageUr] || '',
    button_text: map[APP_WIDGET_KEYS.buttonText] || '',
    article_id: map[APP_WIDGET_KEYS.articleId] || null,
  };
}

/** The post a widget points at, as customers of that city would find it. */
export async function readWidgetArticle(articleId: string | null, cityId: string | null): Promise<WidgetArticle | null> {
  if (!articleId || !isValidUUID(articleId)) return null;
  try {
    const r = await query(
      `SELECT a.id, a.slug, a.title, a.kind, to_char(a.offer_ends_on, 'YYYY-MM-DD') AS offer_ends_on,
              (${articleVisibleSql('a', 'sc')} AND NOT ${offerEndedSql('a')}
               AND (a.city_id IS NULL OR a.city_id = $2::uuid)) IS TRUE AS live
         FROM articles a LEFT JOIN service_cities sc ON sc.id = a.city_id
        WHERE a.id = $1`,
      [articleId, cityId]
    );
    return (r.rows[0] as WidgetArticle | undefined) ?? null;
  } catch (err) {
    if (isMissingTable(err)) return null;
    throw err;
  }
}

export interface PublicAppWidget {
  enabled: boolean;
  title: string;
  message: string;
  message_ur: string;
  button_text: string;
  /** The page a tap opens; null = the shop. `ends_on`: last day (Pakistan) it may be shown. */
  link: { slug: string; title: string; kind: string; ends_on: string | null } | null;
}

/** What the phones of this city show now. */
export async function fetchPublicAppWidget(cityId: string | null): Promise<PublicAppWidget> {
  const city = cityId && isValidUUID(cityId) ? cityId : null;
  const stored = [city ? await readStoredWidget(city) : null, await readStoredWidget(null)];
  // Offering the widget at all is the choice of the nearest one that is set.
  const enabled = (stored[0] ?? stored[1])?.enabled ?? true;
  for (const w of stored) {
    if (!w || !w.enabled) continue;
    const article = await readWidgetArticle(w.article_id, city);
    if (w.article_id && !article?.live) continue;
    return {
      enabled,
      title: w.title,
      // An empty line stays empty when the other one is filled in.
      message: w.message || (w.message_ur ? '' : APP_WIDGET_DEFAULTS.message),
      message_ur: w.message_ur || (w.message ? '' : APP_WIDGET_DEFAULTS.message_ur),
      button_text: w.button_text,
      link: article ? { slug: article.slug, title: article.title, kind: article.kind, ends_on: article.offer_ends_on } : null,
    };
  }
  const { article_id: _none, ...plain } = APP_WIDGET_DEFAULTS;
  return { ...plain, enabled, link: null };
}

export async function saveWidget(values: AppWidgetSettings, cityId: string | null, userId?: string): Promise<void> {
  const rows: [string, string][] = [
    [APP_WIDGET_KEYS.enabled, String(values.enabled)],
    [APP_WIDGET_KEYS.title, values.title],
    [APP_WIDGET_KEYS.message, values.message],
    [APP_WIDGET_KEYS.messageUr, values.message_ur],
    [APP_WIDGET_KEYS.buttonText, values.button_text],
    [APP_WIDGET_KEYS.articleId, values.article_id ?? ''],
  ];
  for (const [key, value] of rows) await upsertKeyedSetting(key, value, cityId, userId);
}

/** Drop a city's own widget: the general one shows there again. */
export async function removeCityWidget(cityId: string): Promise<void> {
  await query('DELETE FROM site_settings WHERE key = ANY($1::text[]) AND city_id = $2', [Object.values(APP_WIDGET_KEYS), cityId]);
}

/** The request over what is stored now; fields that were not sent keep their value. */
export function mergeWidgetInput(body: Record<string, unknown>, now: AppWidgetSettings): AppWidgetSettings {
  const text = (key: string, old: string, max: number) =>
    body[key] === undefined ? old : cleanText(body[key], true).slice(0, max).trim();
  return {
    enabled: body.enabled === undefined ? now.enabled : body.enabled === true || body.enabled === 'true',
    title: text('title', now.title, APP_WIDGET_LIMITS.title) || APP_WIDGET_DEFAULTS.title,
    message: text('message', now.message, APP_WIDGET_LIMITS.message),
    message_ur: text('message_ur', now.message_ur, APP_WIDGET_LIMITS.messageUr),
    button_text: text('button_text', now.button_text, APP_WIDGET_LIMITS.buttonText),
    article_id: body.article_id === undefined ? now.article_id : body.article_id ? String(body.article_id) : null,
  };
}
