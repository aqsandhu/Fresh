// Addresses of info pages, blog posts and offers: inside the app (the widget
// opens them) and on the website (what a customer shares).
export const WEBSITE_URL = 'https://www.freshbazar.pk';

/** Must match app.json > scheme. */
const APP_SCHEME = 'freshbazar';
const SLUG = '[a-z0-9]+(?:-[a-z0-9]+)*';

export const articleAppUrl = (slug: string) => `${APP_SCHEME}://article/${slug}`;
export const articleWebUrl = (slug: string) => `${WEBSITE_URL}/blog/${slug}`;

/** The post an incoming app link asks for. Any app can send one, so only a plain slug is accepted. */
export function slugFromAppUrl(url: string | null | undefined): string | null {
  return new RegExp(`^${APP_SCHEME}://article/(${SLUG})/?$`).exec(url ?? '')?.[1] ?? null;
}

/** The post behind a link inside a text: "/blog/eid-offer" or the same on our website. */
export function slugFromHref(href: string): string | null {
  return new RegExp(`^(?:https?://(?:www\\.)?freshbazar\\.pk)?/blog/(${SLUG})/?$`, 'i').exec(href)?.[1] ?? null;
}
