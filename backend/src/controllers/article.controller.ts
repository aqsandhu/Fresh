// ============================================================================
// ARTICLES CONTROLLER — info, blog posts and offers (migration 83).
// Public: the published posts of a city plus the ones for every city.
// Admin: a city admin writes for their own city; the super admin for any city
// or for all cities at once.
// ============================================================================

import { Request, Response } from 'express';
import { query } from '../config/database';
import { deleteStoragePaths } from '../config/storage';
import { asyncHandler } from '../middleware';
import { asCaughtError } from '../utils/caughtError';
import { isMissingTable } from '../utils/dbErrors';
import { resolveCityScope, resolvePublicCityId } from '../utils/cityScope';
import {
  createdResponse,
  errorResponse,
  notFoundResponse,
  paginatedResponse,
  successResponse,
} from '../utils/response';
import { isValidUUID, parsePagination } from '../utils/validators';
import logger from '../utils/logger';
import {
  ARTICLE_KINDS,
  ARTICLE_LANGUAGES,
  ARTICLE_LIMITS,
  articleImagePath,
  articleVisibleSql,
  bodyImageUrls,
  cleanText,
  excerptOf,
  offerEndedSql,
  slugFor,
  type ArticleKind,
  type ArticleLanguage,
  type ArticleRow,
} from '../utils/articles';

// The day as text: a DATE column must not pass through a time zone.
const COLUMNS = `a.id, a.city_id, a.kind, a.language, a.slug, a.title, a.summary, a.body, a.cover_url,
  a.status, a.published_at, to_char(a.offer_ends_on, 'YYYY-MM-DD') AS offer_ends_on,
  a.created_at, a.updated_at, sc.name AS city_name, sc.is_active AS city_active,
  ${offerEndedSql('a')} AS offer_ended`;
const FROM = `FROM articles a LEFT JOIN service_cities sc ON sc.id = a.city_id`;

type Row = ArticleRow & { offer_ended: boolean };

const publicCard = (r: Row) => ({
  id: r.id,
  kind: r.kind,
  language: r.language,
  slug: r.slug,
  title: r.title,
  excerpt: excerptOf(r),
  cover_url: r.cover_url,
  city_name: r.city_id ? r.city_name ?? null : null,
  published_at: r.published_at,
  updated_at: r.updated_at,
  offer_ends_on: r.offer_ends_on,
  offer_ended: r.offer_ended,
});

// ── Public ──────────────────────────────────────────────────────────────────

/**
 * GET /api/articles?kind=blog&city_id=...&page=1&limit=12
 * The city's published posts + the ones for every city, newest first. Offers
 * that have ended are left out. `all_cities=1` (the sitemap) lists every city.
 */
export const listPublicArticles = asyncHandler(async (req: Request, res: Response) => {
  const { page, limit, offset } = parsePagination(req.query.page, req.query.limit, { defaultLimit: 12 });
  const kind = String(req.query.kind ?? '');
  const params: unknown[] = [];
  let where = `${articleVisibleSql('a', 'sc')} AND NOT ${offerEndedSql('a')}`;

  if ((ARTICLE_KINDS as readonly string[]).includes(kind)) {
    params.push(kind);
    where += ` AND a.kind = $${params.length}`;
  }
  if (req.query.all_cities !== '1') {
    const cityId = await resolvePublicCityId(req);
    if (cityId && isValidUUID(cityId)) {
      params.push(cityId);
      where += ` AND (a.city_id IS NULL OR a.city_id = $${params.length})`;
    } else {
      where += ' AND a.city_id IS NULL';
    }
  }

  try {
    const [rows, count] = await Promise.all([
      query(
        `SELECT ${COLUMNS} ${FROM} WHERE ${where}
          ORDER BY a.published_at DESC, a.id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      ),
      query(`SELECT COUNT(*)::int AS n ${FROM} WHERE ${where}`, params),
    ]);
    return paginatedResponse(res, (rows.rows as Row[]).map(publicCard), page, limit, count.rows[0].n, 'Articles');
  } catch (err) {
    // Code deployed before the migration: no posts yet, not an error.
    if (isMissingTable(err)) return paginatedResponse(res, [], page, limit, 0, 'Articles');
    throw err;
  }
});

/**
 * GET /api/articles/:slug — one published post, from any city (a link shared
 * with someone in another city must open). An offer that has ended still
 * opens and says so.
 */
export const getPublicArticle = asyncHandler(async (req: Request, res: Response) => {
  const slug = String(req.params.slug || '').toLowerCase();
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) return notFoundResponse(res, 'This page was not found');
  try {
    const r = await query(`SELECT ${COLUMNS} ${FROM} WHERE a.slug = $1 AND ${articleVisibleSql('a', 'sc')}`, [slug]);
    const row = r.rows[0] as Row | undefined;
    if (!row) return notFoundResponse(res, 'This page was not found');
    return successResponse(res, { ...publicCard(row), summary: row.summary, body: row.body }, 'Article');
  } catch (err) {
    if (isMissingTable(err)) return notFoundResponse(res, 'This page was not found');
    throw err;
  }
});

// ── Admin ───────────────────────────────────────────────────────────────────

const isSuper = (req: Request) => req.user?.role === 'super_admin';

const adminView = (r: Row, canEdit: boolean) => ({
  id: r.id,
  city_id: r.city_id,
  city_name: r.city_id ? r.city_name ?? null : null,
  kind: r.kind,
  language: r.language,
  slug: r.slug,
  title: r.title,
  summary: r.summary,
  excerpt: excerptOf(r),
  cover_url: r.cover_url,
  status: r.status,
  published_at: r.published_at,
  offer_ends_on: r.offer_ends_on,
  offer_ended: r.offer_ended,
  created_at: r.created_at,
  updated_at: r.updated_at,
  can_edit: canEdit,
});

async function readById(id: string): Promise<Row | null> {
  if (!isValidUUID(id)) return null;
  const r = await query(`SELECT ${COLUMNS} ${FROM} WHERE a.id = $1`, [id]);
  return (r.rows[0] as Row | undefined) ?? null;
}

/**
 * The post, when this admin may see it (their city + all-cities posts) and —
 * for a change — may edit it (a city admin never touches an all-cities post).
 */
async function loadForAdmin(req: Request, res: Response, forChange: boolean): Promise<Row | null> {
  const row = await readById(req.params.id);
  if (!row) {
    notFoundResponse(res, 'Post not found');
    return null;
  }
  if (isSuper(req)) return row;
  const scope = await resolveCityScope(req);
  if (row.city_id !== null && row.city_id !== scope.cityId) {
    notFoundResponse(res, 'Post not found'); // another city's post is not theirs to know about
    return null;
  }
  if (forChange && row.city_id === null) {
    errorResponse(res, 'This post is for all cities. Only the super admin can change it.', 403);
    return null;
  }
  return row;
}

/** GET /api/admin/articles?kind=&status=&search=&page= */
export const listAdminArticles = asyncHandler(async (req: Request, res: Response) => {
  const scope = await resolveCityScope(req);
  const { page, limit, offset } = parsePagination(req.query.page, req.query.limit);
  const params: unknown[] = [];
  let where = 'TRUE';
  // A chosen (or fixed) city: its own posts and the ones for every city.
  if (scope.cityId) {
    params.push(scope.cityId);
    where += ` AND (a.city_id = $${params.length} OR a.city_id IS NULL)`;
  } else if (!isSuper(req)) {
    where += ' AND FALSE';
  }
  const kind = String(req.query.kind ?? '');
  if ((ARTICLE_KINDS as readonly string[]).includes(kind)) {
    params.push(kind);
    where += ` AND a.kind = $${params.length}`;
  }
  if (req.query.status === 'draft' || req.query.status === 'published') {
    params.push(req.query.status);
    where += ` AND a.status = $${params.length}`;
  }
  const search = cleanText(req.query.search, true).slice(0, 100);
  if (search) {
    params.push(`%${search.replace(/[\\%_]/g, '\\$&')}%`);
    where += ` AND (a.title ILIKE $${params.length} OR a.slug ILIKE $${params.length})`;
  }

  const [rows, count] = await Promise.all([
    query(
      `SELECT ${COLUMNS} ${FROM} WHERE ${where}
        ORDER BY a.updated_at DESC, a.id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    ),
    query(`SELECT COUNT(*)::int AS n ${FROM} WHERE ${where}`, params),
  ]);
  return paginatedResponse(
    res,
    (rows.rows as Row[]).map((r) => adminView(r, isSuper(req) || r.city_id !== null)),
    page,
    limit,
    count.rows[0].n,
    'Posts'
  );
});

/** GET /api/admin/articles/:id — with the full text. */
export const getAdminArticle = asyncHandler(async (req: Request, res: Response) => {
  const row = await loadForAdmin(req, res, false);
  if (!row) return;
  successResponse(res, { ...adminView(row, isSuper(req) || row.city_id !== null), body: row.body }, 'Post');
});

interface ArticleInput {
  kind: ArticleKind;
  language: ArticleLanguage;
  title: string;
  summary: string;
  body: string;
  coverUrl: string | null;
  status: 'draft' | 'published';
  offerEndsOn: string | null;
}

/** The request merged over what is stored; a sentence for the admin when it cannot be saved. */
function readInput(body: Record<string, unknown>, old: Row | null): { input: ArticleInput } | { error: string } {
  const has = (k: string) => body[k] !== undefined;
  const kind = (has('kind') ? String(body.kind) : old?.kind ?? 'info') as ArticleKind;
  if (!ARTICLE_KINDS.includes(kind)) return { error: 'Choose what this is: information, blog post or offer.' };
  const language = (has('language') ? String(body.language) : old?.language ?? 'ur') as ArticleLanguage;
  if (!ARTICLE_LANGUAGES.includes(language)) return { error: 'Choose the language: Urdu or English.' };
  const status = has('status') ? String(body.status) : old?.status ?? 'draft';
  if (status !== 'draft' && status !== 'published') return { error: 'A post is either a draft or published.' };

  const title = has('title') ? cleanText(body.title, true) : old?.title ?? '';
  if (!title) return { error: 'Write a title.' };
  if (title.length > ARTICLE_LIMITS.title) return { error: `The title is too long (${ARTICLE_LIMITS.title} letters at most).` };
  const summary = has('summary') ? cleanText(body.summary, true) : old?.summary ?? '';
  if (summary.length > ARTICLE_LIMITS.summary) return { error: `The short description is too long (${ARTICLE_LIMITS.summary} letters at most).` };
  const text = has('body') ? cleanText(body.body) : old?.body ?? '';
  if (text.length > ARTICLE_LIMITS.body) return { error: `The text is too long (${ARTICLE_LIMITS.body} letters at most).` };
  if (status === 'published' && !text) return { error: 'Write the text before publishing. You can save it as a draft.' };

  // Only pictures uploaded here: a picture from another site can vanish,
  // change, or watch who opens the page.
  const images = bodyImageUrls(text);
  if (images.length > ARTICLE_LIMITS.images) return { error: `At most ${ARTICLE_LIMITS.images} pictures in one post.` };
  const known = new Set(old ? bodyImageUrls(old.body) : []);
  if (images.some((u) => !known.has(u) && !articleImagePath(u))) {
    return { error: 'Add pictures with the "Add picture" button. A picture address from another website cannot be used.' };
  }
  const coverUrl = has('cover_url') ? cleanText(body.cover_url, true) || null : old?.cover_url ?? null;
  if (coverUrl && coverUrl !== old?.cover_url && !articleImagePath(coverUrl)) {
    return { error: 'Upload the main picture with the button on this page.' };
  }

  let offerEndsOn: string | null = null;
  if (kind === 'offer') {
    offerEndsOn = has('offer_ends_on') ? cleanText(body.offer_ends_on, true) || null : old?.offer_ends_on ?? null;
    if (offerEndsOn) {
      const d = new Date(`${offerEndsOn}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(offerEndsOn) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== offerEndsOn) {
        return { error: "The offer's last day is not a valid date." };
      }
    }
  }
  return { input: { kind, language, title, summary, body: text, coverUrl, status, offerEndsOn } };
}

/** Delete pictures no post uses any more (best effort, never fails the save). */
async function dropUnusedImages(urls: (string | null)[]): Promise<void> {
  try {
    const gone: string[] = [];
    for (const url of new Set(urls)) {
      const p = articleImagePath(url);
      if (!p || !url) continue;
      const used = await query('SELECT 1 FROM articles WHERE cover_url = $1 OR position($1 IN body) > 0 LIMIT 1', [url]);
      if (used.rows.length === 0) gone.push(p);
    }
    if (gone.length > 0) await deleteStoragePaths(gone);
  } catch (err) {
    logger.warn('Old article pictures were not removed', { error: asCaughtError(err).message });
  }
}

const isSlugTaken = (err: unknown) => {
  const e = asCaughtError(err);
  return e.code === '23505' && String(e.constraint || '').includes('slug');
};

/** POST /api/admin/articles — the super admin may send city_id ('' = all cities). */
export const createArticle = asyncHandler(async (req: Request, res: Response) => {
  const scope = await resolveCityScope(req);
  const body = (req.body ?? {}) as Record<string, unknown>;

  let cityId: string | null;
  if (isSuper(req)) {
    cityId = body.city_id !== undefined ? (body.city_id ? String(body.city_id) : null) : scope.cityId;
    if (cityId) {
      if (!isValidUUID(cityId)) return errorResponse(res, 'Choose a city from the list.', 400);
      const known = await query('SELECT 1 FROM service_cities WHERE id = $1', [cityId]);
      if (known.rows.length === 0) return errorResponse(res, 'Choose a city from the list.', 400);
    }
  } else {
    cityId = scope.cityId;
    if (!cityId) return errorResponse(res, 'Your admin account is not assigned to a city.', 403);
  }

  const read = readInput(body, null);
  if ('error' in read) return errorResponse(res, read.error, 400);
  const v = read.input;
  const base = slugFor(cleanText(body.slug, true), v.title, v.kind);

  for (let attempt = 0; attempt < 6; attempt++) {
    const slug = attempt === 0 ? base : `${base.slice(0, 90)}-${attempt < 4 ? attempt + 1 : Math.random().toString(36).slice(2, 7)}`;
    try {
      const made = await query(
        `INSERT INTO articles (city_id, kind, language, slug, title, summary, body, cover_url, status, published_at, offer_ends_on, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::varchar, CASE WHEN $9::varchar = 'published' THEN NOW() END, $10, $11, $11)
         RETURNING id`,
        [cityId, v.kind, v.language, slug, v.title, v.summary, v.body, v.coverUrl, v.status, v.offerEndsOn, req.user?.id ?? null]
      );
      const row = (await readById(made.rows[0].id)) as Row;
      logger.info('Article created', { id: row.id, status: row.status, cityId, by: req.user?.id });
      return createdResponse(res, { ...adminView(row, true), body: row.body }, v.status === 'published' ? 'Published' : 'Draft saved');
    } catch (err) {
      if (!isSlugTaken(err)) throw err;
    }
  }
  return errorResponse(res, 'This web address is already used. Type a different one.', 409);
});

/**
 * PUT /api/admin/articles/:id — any of the fields. `expected_updated_at` (the
 * version the admin opened) stops one person silently overwriting another.
 */
export const updateArticle = asyncHandler(async (req: Request, res: Response) => {
  const old = await loadForAdmin(req, res, true);
  if (!old) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const changedMeanwhile = 'Someone else changed this post while you had it open. Open it again to see their changes.';
  const oldStamp = new Date(old.updated_at).getTime();
  if (body.expected_updated_at !== undefined && new Date(String(body.expected_updated_at)).getTime() !== oldStamp) {
    return errorResponse(res, changedMeanwhile, 409);
  }
  const read = readInput(body, old);
  if ('error' in read) return errorResponse(res, read.error, 400);
  const v = read.input;

  // The address can change only until the first publishing: later it is in
  // people's chats and in Google.
  let slug = old.slug;
  if (body.slug !== undefined && !old.published_at) {
    const typed = cleanText(body.slug, true);
    if (typed && typed !== old.slug) slug = slugFor(typed, v.title, v.kind);
  }

  try {
    const r = await query(
      `UPDATE articles SET kind = $1, language = $2, slug = $3, title = $4, summary = $5, body = $6, cover_url = $7,
              status = $8::varchar,
              published_at = CASE WHEN $8::varchar = 'published' THEN COALESCE(published_at, NOW()) ELSE published_at END,
              offer_ends_on = $9, updated_by = $10, updated_at = NOW()
        WHERE id = $11 AND date_trunc('milliseconds', updated_at) = $12::timestamptz
        RETURNING id`,
      [v.kind, v.language, slug, v.title, v.summary, v.body, v.coverUrl, v.status, v.offerEndsOn, req.user?.id ?? null, old.id, new Date(oldStamp).toISOString()]
    );
    if (r.rows.length === 0) return errorResponse(res, changedMeanwhile, 409);
  } catch (err) {
    if (isSlugTaken(err)) return errorResponse(res, 'This web address is already used. Type a different one.', 409);
    throw err;
  }
  await dropUnusedImages([old.cover_url, ...bodyImageUrls(old.body)]);

  const row = (await readById(old.id)) as Row;
  logger.info('Article updated', { id: row.id, status: row.status, by: req.user?.id });
  const message = v.status !== old.status ? (v.status === 'published' ? 'Published' : 'Taken off the website and app') : 'Saved';
  successResponse(res, { ...adminView(row, true), body: row.body }, message);
});

/** DELETE /api/admin/articles/:id */
export const deleteArticle = asyncHandler(async (req: Request, res: Response) => {
  const old = await loadForAdmin(req, res, true);
  if (!old) return;
  await query('DELETE FROM articles WHERE id = $1', [old.id]);
  await dropUnusedImages([old.cover_url, ...bodyImageUrls(old.body)]);
  logger.info('Article deleted', { id: old.id, slug: old.slug, by: req.user?.id });
  successResponse(res, { id: old.id }, 'Post deleted');
});

/** POST /api/admin/articles/images (multipart "image") → { url } */
export const uploadArticleImage = asyncHandler(async (req: Request, res: Response) => {
  const file = req.file as Express.Multer.File | undefined;
  if (!file?.buffer?.length || !file.url) return errorResponse(res, 'Choose a picture (JPG, PNG or WebP).', 400);
  createdResponse(res, { url: file.url }, 'Picture added');
});
