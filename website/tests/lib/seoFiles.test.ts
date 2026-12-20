// robots.txt, sitemap.xml, the web manifest and the server reads behind them.
import robots from '@/app/robots'
import sitemap from '@/app/sitemap'
import manifest from '@/app/manifest'
import ProductPage from '@/app/(shop)/product/[id]/page'
import CategoryPage from '@/app/(shop)/category/[slug]/page'
import { readAllProducts } from '@/lib/seo/serverCatalog'

jest.mock('next/navigation', () => ({ notFound: jest.fn(() => { throw new Error('NEXT_NOT_FOUND') }) }))
jest.mock('@/app/(shop)/product/[id]/ProductDetailClient', () => ({ __esModule: true, default: () => null }))
jest.mock('@/app/(shop)/category/[slug]/CategoryClient', () => ({ __esModule: true, default: () => null }))

type Route = { status?: number; data?: unknown; meta?: unknown }

function api(handler: (url: string) => Route | undefined) {
  const calls: string[] = []
  global.fetch = jest.fn(async (url: string) => {
    calls.push(String(url))
    const route = handler(String(url)) || { status: 404 }
    const status = route.status ?? 200
    return { ok: status >= 200 && status < 300, status, json: async () => ({ data: route.data, meta: route.meta }) }
  }) as unknown as typeof fetch
  return calls
}

afterEach(() => {
  ;(global as { fetch?: unknown }).fetch = jest.fn()
})

describe('robots.txt', () => {
  it('points at the www sitemap and keeps private pages out', () => {
    const r = robots()
    expect(r.sitemap).toEqual(['https://www.freshbazar.pk/sitemap.xml'])
    expect(r.host).toBe('https://www.freshbazar.pk')
    const rules = Array.isArray(r.rules) ? r.rules[0] : r.rules
    expect(rules.disallow).toEqual(expect.arrayContaining(['/api/', '/checkout', '/orders', '/profile', '/track/']))
    // the shop itself is open
    expect(rules.allow).toBe('/')
    expect(rules.disallow).not.toEqual(expect.arrayContaining(['/product', '/category', '/products']))
  })
})

describe('sitemap.xml', () => {
  it('lists every product by its slug address on www, with its own date and picture', async () => {
    api((url) => {
      if (url.includes('/site-settings/cities')) return { data: [{ id: 'city-a' }] }
      if (url.includes('/categories')) return { data: [{ id: 'c1', slug: 'sabzi', image_url: 'https://cdn.test/sabzi.jpg' }, { id: 'c2', slug: 'sabzi' }] }
      if (url.includes('/products')) {
        return {
          data: [
            { id: 'p1', slug: 'aloo', updated_at: '2026-12-01T10:00:00.000Z', primary_image: 'https://cdn.test/aloo.jpg' },
            { id: 'p2', slug: null, updated_at: 'not a date' },
          ],
          meta: { page: 1, totalPages: 1 },
        }
      }
      return undefined
    })
    const entries = await sitemap()
    const urls = entries.map((e) => e.url)
    expect(urls[0]).toBe('https://www.freshbazar.pk')
    expect(urls).toContain('https://www.freshbazar.pk/products')
    expect(urls.filter((u) => u === 'https://www.freshbazar.pk/category/sabzi')).toHaveLength(1) // de-duplicated
    const aloo = entries.find((e) => e.url === 'https://www.freshbazar.pk/product/aloo')
    expect(aloo?.lastModified).toEqual(new Date('2026-12-01T10:00:00.000Z'))
    expect(aloo?.images).toEqual(['https://cdn.test/aloo.jpg'])
    expect(urls).toContain('https://www.freshbazar.pk/product/p2') // no slug → id
    expect(urls.every((u) => !u.startsWith('https://freshbazar.pk'))).toBe(true)
    // private pages never appear
    expect(urls.some((u) => /\/(cart|checkout|login|profile|orders)$/.test(u))).toBe(false)
  })

  it('still builds (static pages) when the API is down', async () => {
    global.fetch = jest.fn(async () => { throw new Error('down') }) as unknown as typeof fetch
    const entries = await sitemap()
    expect(entries.length).toBeGreaterThanOrEqual(13)
    expect(entries.every((e) => e.url.startsWith('https://www.freshbazar.pk'))).toBe(true)
  })

  it('walks every page of products — the API gives 100 a page (the old sitemap stopped at the first 100)', async () => {
    const calls = api((url) => {
      if (url.includes('/site-settings/cities')) return { data: [{ id: 'city-a' }] }
      const page = Number(new URL(url).searchParams.get('page'))
      const rows = Array.from({ length: page < 3 ? 100 : 20 }, (_, i) => ({ id: `p${page}-${i}`, slug: `s${page}-${i}` }))
      return { data: rows, meta: { page, totalPages: 3 } }
    })
    const all = await readAllProducts()
    expect(all).toHaveLength(220)
    const productCalls = calls.filter((u) => u.includes('/products?'))
    expect(productCalls).toHaveLength(3)
    expect(productCalls.every((u) => u.includes('city_id=city-a') && u.includes('limit=100'))).toBe(true)
  })
})

describe('manifest', () => {
  it('names the app and uses the generated square icons', () => {
    const m = manifest()
    expect(m.short_name).toBe('Fresh Bazar')
    expect(m.start_url).toBe('/')
    expect(m.icons?.map((i) => i.src)).toEqual(['/icon', '/apple-icon'])
  })
})

describe('pages the API does not know', () => {
  it('a missing product is a real 404, not an empty page for Google to index', async () => {
    api((url) => (url.includes('/site-settings/cities') ? { data: [] } : { status: 404 }))
    await expect(ProductPage({ params: Promise.resolve({ id: 'gone' }) })).rejects.toThrow('NEXT_NOT_FOUND')
    await expect(CategoryPage({ params: Promise.resolve({ slug: 'gone' }) })).rejects.toThrow('NEXT_NOT_FOUND')
  })

  it('an unreachable API is NOT a 404 — the page renders and loads in the browser as before', async () => {
    api(() => ({ status: 503 }))
    await expect(ProductPage({ params: Promise.resolve({ id: 'aloo' }) })).resolves.toBeTruthy()
    await expect(CategoryPage({ params: Promise.resolve({ slug: 'sabzi' }) })).resolves.toBeTruthy()
  })

  it('a product page carries Product + Breadcrumb structured data', async () => {
    api((url) => {
      if (url.includes('/site-settings/cities')) return { data: [] }
      if (url.includes('/products/slug/aloo')) {
        return { data: { id: 'p1', slug: 'aloo', name_en: 'Aloo', price: '120', unit_type: 'kg', stock_quantity: '5', category_name: 'Sabzi', category_slug: 'sabzi' } }
      }
      return undefined
    })
    const tree = JSON.stringify(await ProductPage({ params: Promise.resolve({ id: 'aloo' }) }))
    expect(tree).toContain('"@type":"Product"')
    expect(tree).toContain('"@type":"BreadcrumbList"')
    expect(tree).toContain('https://www.freshbazar.pk/category/sabzi')
  })
})

describe('a sleeping API never holds a page', () => {
  it('every server read carries a time limit, and a read that runs out of time is "could not ask" — not a 404', async () => {
    const signals: unknown[] = []
    global.fetch = jest.fn(async (_url: string, init?: { signal?: AbortSignal }) => {
      signals.push(init?.signal)
      throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
    }) as unknown as typeof fetch
    await expect(ProductPage({ params: Promise.resolve({ id: 'aloo' }) })).resolves.toBeTruthy()
    expect(signals.length).toBeGreaterThan(0)
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true)
  })
})
