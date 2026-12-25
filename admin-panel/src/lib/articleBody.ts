// EXACT COPY of packages/shared-types/src/articleBody.ts, for the preview while
// writing: this panel does not use the shared package. Change that file and
// copy it here; lib/__tests__/articleBody.test.ts fails when they differ.
// ============================================================================
// The text of an info page, blog post or offer (articles.body, migration 83),
// read into blocks that the website and the customer app draw themselves.
//
// The office types plain text with a few signs; it is NEVER treated as HTML:
//   ## Heading      ### Smaller heading
//   - item          1. item
//   **bold**        [words](https://address)   https://address
//   ![caption](picture address)   on a line of its own
// An empty line starts a new paragraph. Anything else is shown as typed.
//
// The admin panel keeps an exact copy for its preview
// (admin-panel/src/lib/articleBody.ts, checked by a test there).
// ============================================================================

export type ArticleInline =
  | { type: 'text'; text: string; bold?: boolean }
  | { type: 'link'; text: string; href: string };

export type ArticleBlock =
  | { type: 'heading'; level: 2 | 3; content: ArticleInline[] }
  | { type: 'paragraph'; content: ArticleInline[] }
  | { type: 'list'; ordered: boolean; start: number; items: ArticleInline[][] }
  | { type: 'image'; url: string; caption: string };

/**
 * An address a customer may be sent to: a page of our own site ("/products"),
 * a web page, a phone number or an e-mail. Everything else (javascript:, data:,
 * "//other-site") is refused, and the words are shown without a link.
 */
export function safeHref(raw: string): string | null {
  const href = raw.trim();
  if (/^\/(?![/\\])[^\s\\]*$/.test(href)) return href;
  if (/^https?:\/\/[^\s/\\?#@]+([/?#][^\s\\]*)?$/i.test(href)) return href;
  if (/^tel:\+?[\d-]{3,20}$/i.test(href)) return href;
  if (/^mailto:[^\s@?&]+@[^\s@?&]+$/i.test(href)) return href;
  return null;
}

const INLINE_RE = /\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()[\]"'،۔]+)/g;

export function parseInline(text: string): ArticleInline[] {
  const out: ArticleInline[] = [];
  const push = (part: ArticleInline) => {
    const last = out[out.length - 1];
    if (part.type === 'text' && last?.type === 'text' && !part.bold && !last.bold) last.text += part.text;
    else if (part.text) out.push(part);
  };
  let at = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    const start = m.index ?? 0;
    push({ type: 'text', text: text.slice(at, start) });
    at = start + m[0].length;
    if (m[1] !== undefined) {
      push({ type: 'text', text: m[1], bold: true });
    } else if (m[2] !== undefined) {
      const href = safeHref(m[3]);
      push(href ? { type: 'link', text: m[2], href } : { type: 'text', text: m[2] });
    } else {
      // The full stop that ends the sentence is not part of the address.
      const url = m[4].replace(/[.,;:!?؟]+$/, '');
      const href = safeHref(url);
      push(href ? { type: 'link', text: url, href } : { type: 'text', text: url });
      push({ type: 'text', text: m[4].slice(url.length) });
    }
  }
  push({ type: 'text', text: text.slice(at) });
  return out;
}

const HEADING_RE = /^(#{1,3})\s+(.+)$/;
const IMAGE_RE = /^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)$/;
const BULLET_RE = /^[-*•]\s+(.+)$/;
const NUMBER_RE = /^(\d{1,3})[.)]\s+(.+)$/;

export function parseArticleBody(body: string | null | undefined): ArticleBlock[] {
  const blocks: ArticleBlock[] = [];
  let paragraph: string[] = [];
  let list: Extract<ArticleBlock, { type: 'list' }> | null = null;

  const endParagraph = () => {
    if (paragraph.length > 0) blocks.push({ type: 'paragraph', content: parseInline(paragraph.join('\n')) });
    paragraph = [];
  };
  const endAll = () => {
    endParagraph();
    list = null;
  };
  const addItem = (ordered: boolean, start: number, text: string) => {
    endParagraph();
    if (!list || list.ordered !== ordered) {
      list = { type: 'list', ordered, start, items: [] };
      blocks.push(list);
    }
    list.items.push(parseInline(text));
  };

  for (const rawLine of String(body ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim();
    let m: RegExpExecArray | null;
    if (!line) {
      endAll();
    } else if ((m = HEADING_RE.exec(line))) {
      endAll();
      blocks.push({ type: 'heading', level: m[1].length === 3 ? 3 : 2, content: parseInline(m[2]) });
    } else if ((m = IMAGE_RE.exec(line))) {
      endAll();
      blocks.push({ type: 'image', url: m[2], caption: m[1].trim() });
    } else if ((m = BULLET_RE.exec(line))) {
      addItem(false, 1, m[1]);
    } else if ((m = NUMBER_RE.exec(line))) {
      addItem(true, Number(m[1]), m[2]);
    } else {
      list = null;
      paragraph.push(line);
    }
  }
  endAll();
  return blocks;
}

// ── What the API sends ──────────────────────────────────────────────────────

export type ArticleKind = 'info' | 'blog' | 'offer';

/** One row of GET /api/articles. */
export interface ApiArticleCard {
  id: string;
  kind: ArticleKind;
  language: 'ur' | 'en';
  slug: string;
  title: string;
  excerpt: string;
  cover_url: string | null;
  /** null = for every city. */
  city_name: string | null;
  published_at: string;
  updated_at: string;
  /** YYYY-MM-DD, the offer's last day in Pakistan. */
  offer_ends_on: string | null;
  offer_ended: boolean;
}

/** GET /api/articles/:slug */
export interface ApiArticle extends ApiArticleCard {
  summary: string;
  body: string;
}

export const ARTICLE_KIND_LABELS: Record<ArticleKind, { en: string; ur: string }> = {
  info: { en: 'Information', ur: 'معلومات' },
  blog: { en: 'Blog', ur: 'بلاگ' },
  offer: { en: 'Offers', ur: 'آفر' },
};

/** "31 دسمبر 2026" / "31 December 2026", the day in Pakistan. */
export function articleDate(value: string | null | undefined, language: 'ur' | 'en'): string {
  if (!value) return '';
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? value
    : (() => {
        const t = new Date(value).getTime();
        return Number.isNaN(t) ? '' : new Date(t + 5 * 3600 * 1000).toISOString().slice(0, 10);
      })();
  if (!day) return '';
  const [y, m, d] = day.split('-').map(Number);
  const months = language === 'ur'
    ? ['جنوری', 'فروری', 'مارچ', 'اپریل', 'مئی', 'جون', 'جولائی', 'اگست', 'ستمبر', 'اکتوبر', 'نومبر', 'دسمبر']
    : ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return `${d} ${months[m - 1]} ${y}`;
}
