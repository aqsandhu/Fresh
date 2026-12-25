// ============================================================================
// ARTICLES (info, blog posts, offers) — the rules shared by the public pages,
// the admin panel and the app widget. Migration 83.
//
// The body is PLAIN TEXT with light markup, never HTML: the website and the
// app turn it into headings, lists, links and pictures themselves
// (packages/shared-types/src/articleBody.ts), so nothing typed or pasted here
// can run as code on a customer's screen.
// ============================================================================

import { getStorageConfig, objectPathFromSupabasePublicUrl } from '../config/storage';
import { TODAY_SQL } from './businessTime';
import { generateSlug } from './validators';

export const ARTICLE_KINDS = ['info', 'blog', 'offer'] as const;
export type ArticleKind = (typeof ARTICLE_KINDS)[number];
export const ARTICLE_LANGUAGES = ['ur', 'en'] as const;
export type ArticleLanguage = (typeof ARTICLE_LANGUAGES)[number];

export const ARTICLE_LIMITS = { title: 160, summary: 300, body: 20000, slug: 100, images: 20 } as const;
/** Storage folder of every article picture; only files in it are ever deleted. */
export const ARTICLE_IMAGE_FOLDER = 'articles';

export interface ArticleRow {
  id: string;
  city_id: string | null;
  kind: ArticleKind;
  language: ArticleLanguage;
  slug: string;
  title: string;
  summary: string;
  body: string;
  cover_url: string | null;
  status: 'draft' | 'published';
  published_at: string | null;
  offer_ends_on: string | null;
  created_at: string;
  updated_at: string;
  city_name?: string | null;
  city_active?: boolean | null;
}

/** An offer is over once its last day has passed in Pakistan. */
export const offerEndedSql = (alias: string): string =>
  `(${alias}.offer_ends_on IS NOT NULL AND ${alias}.offer_ends_on < ${TODAY_SQL})`;

/** Customers may open it: published, and its city (if any) is switched on. */
export const articleVisibleSql = (alias: string, cityAlias: string): string =>
  `(${alias}.status = 'published' AND (${alias}.city_id IS NULL OR ${cityAlias}.is_active = TRUE))`;

/**
 * Typed text as it is stored: no control or direction-override characters
 * (they can hide or reorder what the reader sees), one kind of line ending.
 * The zero-width joiners Urdu needs (U+200C / U+200D) stay.
 */
export function cleanText(value: unknown, oneLine = false): string {
  let s = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
  s = s
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/\t/g, ' ');
  if (oneLine) s = s.replace(/\s+/g, ' ');
  return s.trim();
}

const IMAGE_RE = /!\[[^\]\n]*\]\(([^)\s]*)\)/g;

export function bodyImageUrls(body: string): string[] {
  return [...new Set([...body.matchAll(IMAGE_RE)].map((m) => m[1]))];
}

/** Path in our own bucket of a picture uploaded for an article, else null. */
export function articleImagePath(url: string | null | undefined): string | null {
  const base = getStorageConfig().supabaseUrl;
  if (!url || !base) return null;
  try {
    if (new URL(url).origin !== new URL(base).origin) return null;
  } catch {
    return null;
  }
  const p = objectPathFromSupabasePublicUrl(url);
  return p && p.startsWith(`${ARTICLE_IMAGE_FOLDER}/`) && !p.includes('..') ? p : null;
}

/** The text without its markup — for previews and Google's description. */
export function plainBody(body: string): string {
  return body
    .replace(IMAGE_RE, ' ')
    .replace(/\[([^\]\n]+)\]\([^)\s]*\)/g, '$1')
    .replace(/^\s*(#{1,3}|[-*•]|\d{1,2}[.)])\s+/gm, '')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function excerptOf(row: Pick<ArticleRow, 'summary' | 'body'>, max = 180): string {
  const text = row.summary.trim() || plainBody(row.body);
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * The web address of a post. Latin letters and digits only, so a link pasted
 * in WhatsApp stays readable; an Urdu title with no address typed gets a short
 * neutral one (blog-20261225-k3f9).
 */
export function slugFor(typed: string, title: string, kind: ArticleKind, now = new Date()): string {
  const made = (generateSlug(typed) || generateSlug(title)).slice(0, ARTICLE_LIMITS.slug).replace(/-+$/, '');
  if (made.replace(/[^a-z]/g, '').length >= 3) return made;
  const day = new Date(now.getTime() + 5 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
  const tail = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  return `${kind}-${day}-${tail}`;
}
