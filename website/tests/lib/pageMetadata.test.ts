// Every public page has its own title/description; products and categories
// take theirs (and the share image) from the API.
import { bilingualName, metaText, shareMetadata, staticMetadata } from '@/lib/pageMetadata'
import { generateMetadata as productMeta } from '@/app/(shop)/product/[id]/page'
import { generateMetadata as categoryMeta } from '@/app/(shop)/category/[slug]/page'

jest.mock('next/navigation', () => ({ notFound: jest.fn(() => { throw new Error('NEXT_NOT_FOUND') }) }))
// The pages render client components the metadata tests never touch.
jest.mock('@/app/(shop)/product/[id]/ProductDetailClient', () => ({ __esModule: true, default: () => null }))
jest.mock('@/app/(shop)/category/[slug]/CategoryClient', () => ({ __esModule: true, default: () => null }))

type Route = { status?: number; data?: unknown }

/** A fake API: the first route whose key is part of the URL answers. */
function api(routes: Record<string, Route>) {
  const calls: string[] = []
  const fn = jest.fn(async (url: string) => {
    calls.push(String(url))
    const key = Object.keys(routes).find((k) => String(url).includes(k))
    const route = key ? routes[key] : { status: 404 }
    const status = route.status ?? 200
    return { ok: status >= 200 && status < 300, status, json: async () => ({ data: route.data }) }
  })
  global.fetch = fn as unknown as typeof fetch
  return calls
}

afterEach(() => {
  ;(global as { fetch?: unknown }).fetch = jest.fn()
})

const noCities = { '/site-settings/cities': { data: [] } }

describe('product page metadata', () => {
  it('uses the product name, its description and image; canonical is the slug address', async () => {
    api({
      ...noCities,
      '/products/slug/tomato': {
        data: { id: 'p1', slug: 'tomato', name_en: 'Tomato', name_ur: 'ٹماٹر', short_description: '<b>Red</b>   and fresh', primary_image: 'https://cdn.test/t.jpg' },
      },
    })
    const m = await productMeta({ params: Promise.resolve({ id: 'tomato' }) })
    expect(m.title).toBe('Tomato (ٹماٹر) — Buy Online')
    expect(m.description).toBe('Red and fresh')
    expect(m.alternates?.canonical).toBe('/product/tomato')
    expect(JSON.stringify(m.openGraph)).toContain('https://cdn.test/t.jpg')
    expect(JSON.stringify(m.twitter)).toContain('https://cdn.test/t.jpg')
  })

  it('an id address names the slug address as canonical (one page for Google, not two)', async () => {
    const id = '7c0dae27-85fa-4453-95d0-2f275af5f140'
    api({ ...noCities, [`/products/${id}`]: { data: { id, slug: 'aloo', name_en: 'Aloo' } } })
    const m = await productMeta({ params: Promise.resolve({ id }) })
    expect(m.alternates?.canonical).toBe('/product/aloo')
  })

  it("the admin's own SEO title and description win", async () => {
    api({
      ...noCities,
      '/products/slug/onion': { data: { id: 'p2', slug: 'onion', name_en: 'Onion', meta_title: 'Pyaz online', meta_description: 'Best pyaz in town' } },
    })
    const m = await productMeta({ params: Promise.resolve({ id: 'onion' }) })
    expect(m.title).toBe('Pyaz online')
    expect(m.description).toBe('Best pyaz in town')
  })

  it('falls back quietly when the API is down', async () => {
    global.fetch = jest.fn(async () => { throw new Error('down') }) as unknown as typeof fetch
    expect((await productMeta({ params: Promise.resolve({ id: 'p1' }) })).title).toBe('Product')
  })

  it('writes a description (with the price) when the product has none; no picture → the site share image', async () => {
    api({ ...noCities, '/products/slug/onion': { data: { id: 'p2', slug: 'onion', name_en: 'Onion', category_name: 'Vegetables', price: '120.00', unit_type: 'kg' } } })
    const m = await productMeta({ params: Promise.resolve({ id: 'onion' }) })
    expect(m.description).toMatch(/Buy fresh Onion \(Vegetables\) online\. Rs\. 120\/kg\./)
    expect(JSON.stringify(m.openGraph)).toContain('/opengraph-image')
  })

  it("reads the default city's product first — the one a first-time visitor is shown", async () => {
    const calls = api({
      '/site-settings/cities': { data: [{ id: 'city-a' }, { id: 'city-b' }] },
      '/products/slug/aloo?city_id=city-a': { data: { id: 'p9', slug: 'aloo', name_en: 'Aloo' } },
    })
    await productMeta({ params: Promise.resolve({ id: 'aloo' }) })
    expect(calls.some((u) => u.endsWith('/products/slug/aloo?city_id=city-a'))).toBe(true)
  })

  it('not sold in the default city → the same product from another city still gets its title', async () => {
    api({
      '/site-settings/cities': { data: [{ id: 'city-a' }] },
      '/products/slug/kinnow?city_id=city-a': { status: 404 },
      '/products/slug/kinnow': { data: { id: 'p7', slug: 'kinnow', name_en: 'Kinnow' } },
    })
    const m = await productMeta({ params: Promise.resolve({ id: 'kinnow' }) })
    expect(m.title).toBe('Kinnow — Buy Online')
  })
})

it('category page metadata', async () => {
  api({ ...noCities, '/categories/fruits': { data: { id: 'c1', slug: 'fruits', name_en: 'Fruits', name_ur: 'پھل' } } })
  const m = await categoryMeta({ params: Promise.resolve({ slug: 'fruits' }) })
  expect(m.title).toBe('Fruits (پھل) — Order Online')
  expect(m.alternates?.canonical).toBe('/category/fruits')
  expect(m.description).toMatch(/Fresh Fruits at today's prices/)
})

it('the Urdu name is added once — not when it only repeats the English name', () => {
  expect(bilingualName('Aloo', 'آلو')).toBe('Aloo (آلو)')
  expect(bilingualName('Race Tomato', 'race tomato')).toBe('Race Tomato')
  expect(bilingualName('Aloo', '')).toBe('Aloo')
  expect(bilingualName('Aloo', null)).toBe('Aloo')
})

describe('static pages', () => {
  it('noindex pages, long text', () => {
    expect(staticMetadata('Search', 'x', { noindex: true }).robots).toEqual({ index: false, follow: true })
    expect(metaText('a'.repeat(200), 'f')).toHaveLength(158)
    expect(metaText('', 'fallback')).toBe('fallback')
  })

  // A page that sets openGraph replaces the root layout's whole block, so the
  // share picture and site name must travel with every page's own block.
  it('every page keeps the share picture, site name and a large-image Twitter card', () => {
    const m = staticMetadata('About us', 'Who we are', { path: '/about' })
    const og = m.openGraph as { images?: { url: string }[]; siteName?: string; url?: string }
    expect(og.images?.[0].url).toBe('/opengraph-image')
    expect(og.siteName).toBe('Fresh Bazar Pakistan')
    expect(og.url).toBe('/about')
    expect(m.alternates?.canonical).toBe('/about')
    expect(JSON.stringify(m.twitter)).toContain('summary_large_image')
    expect(shareMetadata('t', 'd', { image: { url: 'https://cdn.test/x.jpg' } }).openGraph).toMatchObject({ images: [{ url: 'https://cdn.test/x.jpg' }] })
  })
})
