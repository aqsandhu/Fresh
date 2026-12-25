// schema.org structured data (JSON-LD) for search engines. Pure functions —
// no network, no React — so every shape is covered by unit tests.
//
// Rule kept throughout: only state what the page really shows. No invented
// ratings, no price for a product without one, no "in stock" for an empty shelf
// (Google removes rich results — and can penalise a site — for markup that
// does not match the visible page).
import { SITE_NAME, absoluteUrl } from '@/lib/siteUrl'
import type { ApiArticle } from '@freshbazar/shared-types'
import type { SeoCategoryRow, SeoProductRow } from './serverCatalog'
import { productPathKey } from './serverCatalog'

type Json = Record<string, unknown>

const UNIT_TEXT: Record<string, { text: string; code?: string }> = {
  kg: { text: 'kg', code: 'KGM' },
  gram: { text: 'g', code: 'GRM' },
  g: { text: 'g', code: 'GRM' },
  dozen: { text: 'dozen', code: 'DZN' },
  piece: { text: 'piece', code: 'C62' },
  pcs: { text: 'piece', code: 'C62' },
  liter: { text: 'litre', code: 'LTR' },
  litre: { text: 'litre', code: 'LTR' },
  pack: { text: 'pack' },
  bundle: { text: 'bundle' },
}

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''))
  return Number.isFinite(n) ? n : 0
}

function plain(text: unknown, max = 5000): string {
  const clean = String(text ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean
}

function httpImage(v: unknown): string | null {
  return typeof v === 'string' && /^https?:\/\//i.test(v) ? v : null
}

/** The business itself — shown in Google's knowledge panel and merchant info. */
export function organizationLd(extra: { phone?: string | null; sameAs?: string[] } = {}): Json {
  return {
    '@context': 'https://schema.org',
    '@type': 'OnlineStore',
    '@id': `${absoluteUrl('/')}#organization`,
    name: SITE_NAME,
    alternateName: ['Fresh Bazar Pakistan', 'FreshBazar', 'فریش بازار'],
    url: absoluteUrl('/'),
    logo: absoluteUrl('/icon'),
    image: absoluteUrl('/opengraph-image'),
    description:
      'Online sabzi, fruit, dry fruit, chicken and atta chakki delivery in Pakistan. Fresh groceries delivered to your door, cash on delivery.',
    areaServed: { '@type': 'Country', name: 'Pakistan' },
    ...(extra.phone
      ? { contactPoint: { '@type': 'ContactPoint', telephone: extra.phone, contactType: 'customer service', areaServed: 'PK', availableLanguage: ['en', 'ur'] } }
      : {}),
    ...(extra.sameAs && extra.sameAs.length > 0 ? { sameAs: extra.sameAs } : {}),
  }
}

/** The site + its search box (lets Google send a search straight to /search). */
export function websiteLd(): Json {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${absoluteUrl('/')}#website`,
    name: SITE_NAME,
    url: absoluteUrl('/'),
    inLanguage: ['en-PK', 'ur-PK'],
    publisher: { '@id': `${absoluteUrl('/')}#organization` },
    potentialAction: {
      '@type': 'SearchAction',
      target: { '@type': 'EntryPoint', urlTemplate: `${absoluteUrl('/search')}?q={search_term_string}` },
      'query-input': 'required name=search_term_string',
    },
  }
}

export function breadcrumbLd(trail: { name: string; path: string }[]): Json {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: trail.map((step, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: step.name,
      item: absoluteUrl(step.path),
    })),
  }
}

/** True when at least one quality the shop sells to consumers has stock. */
export function productInStock(p: SeoProductRow): boolean {
  const row = p as SeoProductRow & {
    consumer_enabled_a?: boolean | null
    consumer_enabled_b?: boolean | null
    consumer_enabled_c?: boolean | null
  }
  const a = row.consumer_enabled_a !== false && num(p.stock_quantity) > 0
  const b = row.consumer_enabled_b !== false && num(p.price_b) > 0 && num(p.stock_quantity_b) > 0
  const c = row.consumer_enabled_c !== false && num(p.price_c) > 0 && num(p.stock_quantity_c) > 0
  return a || b || c
}

/**
 * A product with its price and availability. Returns null when the product has
 * no name or no price — a Product without an offer earns no rich result and
 * only produces Search Console errors.
 */
export function productLd(p: SeoProductRow): Json | null {
  const name = plain(p.name_en || p.name, 150)
  const price = num(p.price)
  if (!name || price <= 0) return null

  const url = absoluteUrl(`/product/${productPathKey(p)}`)
  const images = [p.primary_image, ...(Array.isArray(p.images) ? p.images : [])]
    .map(httpImage)
    .filter((v, i, all): v is string => Boolean(v) && all.indexOf(v) === i)
  const description =
    plain(p.description_en || p.short_description || p.meta_description) ||
    `Fresh ${name} delivered to your door by ${SITE_NAME}.`
  const unit = UNIT_TEXT[String(p.unit_type || '').toLowerCase()]
  const reviewCount = Math.floor(num(p.review_count))
  const rating = num(p.rating_average)

  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    '@id': `${url}#product`,
    name,
    ...(p.name_ur ? { alternateName: plain(p.name_ur, 150) } : {}),
    description,
    ...(images.length > 0 ? { image: images } : {}),
    ...(p.sku ? { sku: String(p.sku) } : { sku: p.id }),
    ...(p.category_name ? { category: plain(p.category_name, 100) } : {}),
    brand: { '@type': 'Brand', name: SITE_NAME },
    offers: {
      '@type': 'Offer',
      url,
      price: price.toFixed(2),
      priceCurrency: 'PKR',
      availability: productInStock(p) ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      itemCondition: 'https://schema.org/NewCondition',
      seller: { '@id': `${absoluteUrl('/')}#organization` },
      ...(unit
        ? {
            priceSpecification: {
              '@type': 'UnitPriceSpecification',
              price: price.toFixed(2),
              priceCurrency: 'PKR',
              unitText: unit.text,
              ...(unit.code ? { referenceQuantity: { '@type': 'QuantitativeValue', value: 1, unitCode: unit.code } } : {}),
            },
          }
        : {}),
    },
    // Stars only when real customers have rated it.
    ...(reviewCount > 0 && rating > 0
      ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: rating.toFixed(1), reviewCount, bestRating: 5, worstRating: 1 } }
      : {}),
  }
}

/** A category page: the list of products it links to. */
export function categoryItemListLd(category: SeoCategoryRow, products: SeoProductRow[]): Json | null {
  const name = plain(category.name_en || category.name, 150)
  const items = products.filter((p) => plain(p.name_en || p.name)).slice(0, 100)
  if (!name || items.length === 0) return null
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: `${name} — ${SITE_NAME}`,
    numberOfItems: items.length,
    itemListElement: items.map((p, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: plain(p.name_en || p.name, 150),
      url: absoluteUrl(`/product/${productPathKey(p)}`),
    })),
  }
}

/** An info page, blog post or offer. Only what the page shows: no invented author. */
export function articleLd(a: ApiArticle): Json {
  const url = absoluteUrl(`/blog/${a.slug}`)
  const image = httpImage(a.cover_url)
  const org = { '@id': `${absoluteUrl('/')}#organization` }
  return {
    '@context': 'https://schema.org',
    '@type': a.kind === 'blog' ? 'BlogPosting' : 'Article',
    '@id': `${url}#article`,
    headline: plain(a.title, 110),
    description: plain(a.excerpt, 300),
    inLanguage: a.language === 'ur' ? 'ur-PK' : 'en-PK',
    mainEntityOfPage: url,
    datePublished: a.published_at,
    dateModified: a.updated_at,
    ...(image ? { image: [image] } : {}),
    author: { '@type': 'Organization', name: SITE_NAME, url: absoluteUrl('/') },
    publisher: org,
  }
}

/** JSON for a <script type="application/ld+json"> tag; "<" is escaped so data can never close the tag. */
export function serializeLd(data: Json | Json[]): string {
  return JSON.stringify(data).replace(/</g, '\\u003c')
}
