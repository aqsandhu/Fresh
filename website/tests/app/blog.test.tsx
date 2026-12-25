// The info / blog pages: the list for the customer's city, one post's page
// (text, offer end, search-engine tags) and the strip on the home page.
import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ApiArticle } from '@freshbazar/shared-types'

jest.mock('next/navigation', () => ({ notFound: jest.fn(() => { throw new Error('NEXT_NOT_FOUND') }) }))
// eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
jest.mock('next/image', () => ({ __esModule: true, default: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} /> }))
let mockCity: string | null = 'c1'
jest.mock('@/context/CityContext', () => ({ useCityContext: () => ({ selectedCityId: mockCity }) }))
const mockList = jest.fn()
jest.mock('@/lib/api', () => ({ articlesApi: { list: (...a: unknown[]) => mockList(...a) }, ARTICLES_PAGE_SIZE: 12 }))

import BlogClient from '@/app/(shop)/blog/BlogClient'
import ArticlePage, { generateMetadata } from '@/app/(shop)/blog/[slug]/page'
import LatestArticlesSection from '@/components/articles/LatestArticlesSection'
import { readAllArticles, readArticles } from '@/lib/seo/serverArticles'

const post = (over: Partial<ApiArticle> = {}): ApiArticle => ({
  id: over.slug || 'a1', kind: 'blog', language: 'ur', slug: 'palak', title: 'پالک کیسے رکھیں', excerpt: 'مختصر', summary: '', body: 'x',
  cover_url: null, city_name: null, published_at: '2026-12-20T08:00:00Z', updated_at: '2026-12-20T08:00:00Z', offer_ends_on: null, offer_ended: false, ...over,
})
const page = (items: ApiArticle[], p = 1, totalPages = 1) => ({ items, page: p, totalPages, total: items.length })
const wrap = (ui: React.ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>)
const answer = (status: number, data?: unknown, meta?: unknown) => {
  global.fetch = jest.fn(async () => ({ ok: status < 300, status, json: async () => ({ data, meta }) })) as unknown as typeof fetch
}
const params = (slug: string) => ({ params: Promise.resolve({ slug }) })

beforeEach(() => { mockCity = 'c1'; mockList.mockReset() })

describe('the list', () => {
  it("shows the server's posts first, then the customer's own city", async () => {
    mockCity = 'c2'
    mockList.mockResolvedValue(page([post({ slug: 'lahore-post', title: 'Lahore post', language: 'en' })]))
    wrap(<BlogClient server={{ cityId: 'c1', items: [post()], total: 1 }} />)
    // another city's list is never shown as this customer's
    expect(screen.queryByText('پالک کیسے رکھیں')).toBeNull()
    const link = await screen.findByRole('link', { name: /Lahore post/ })
    expect(link).toHaveAttribute('href', '/blog/lahore-post')
  })

  it('an Urdu post is marked as Urdu and right to left; an offer shows its last day', async () => {
    mockList.mockResolvedValue(page([post({ kind: 'offer', offer_ends_on: '2026-12-31' })]))
    wrap(<BlogClient server={null} />)
    const card = await screen.findByRole('link', { name: /پالک/ })
    expect(card).toHaveAttribute('lang', 'ur')
    expect(card).toHaveAttribute('dir', 'rtl')
    expect(card).toHaveTextContent('آخری دن: 31 دسمبر 2026')
  })

  it('filters by kind and loads more', async () => {
    mockList.mockImplementation(async ({ page: p, kind }: { page: number; kind?: string }) => page([post({ slug: `${kind || 'all'}-${p}`, title: `${kind || 'all'} ${p}`, language: 'en' })], p, kind ? 1 : 2))
    wrap(<BlogClient server={null} />)
    fireEvent.click(await screen.findByText('Load more'))
    expect(await screen.findByText('all 2')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Offers/ }))
    expect(await screen.findByText('offer 1')).toBeInTheDocument()
    expect(screen.queryByText('all 1')).toBeNull()
    expect(screen.queryByText('Load more')).toBeNull()
  })

  it('no internet is not "nothing here": it says so and tries again', async () => {
    mockList.mockRejectedValueOnce(new Error('down')).mockResolvedValue(page([]))
    wrap(<BlogClient server={null} />)
    fireEvent.click(await screen.findByText('Try again'))
    expect(await screen.findByText('Nothing here yet.')).toBeInTheDocument()
  })
})

describe('the home page strip', () => {
  it('is not drawn while there are no posts', async () => {
    mockList.mockResolvedValue(page([]))
    const { container } = wrap(<LatestArticlesSection server={null} />)
    await waitFor(() => expect(mockList).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })
  it("shows the server's posts at once", () => {
    mockList.mockReturnValue(new Promise(() => undefined))
    wrap(<LatestArticlesSection server={{ cityId: 'c1', items: [post()], total: 1 }} />)
    expect(screen.getByText('پالک کیسے رکھیں')).toBeInTheDocument()
  })
})

describe("one post's page", () => {
  it('draws the text safely: nothing typed becomes HTML or a script link', async () => {
    answer(200, post({ body: '## عنوان\n<script>alert(1)</script> [برا](javascript:alert(1)) [اچھا](/products)\n![x](https://evil.example/p.png)\n![سیب](https://p.supabase.co/storage/v1/a.jpg)' }))
    const { container } = render(await ArticlePage(params('palak')))
    expect(screen.getByRole('heading', { level: 2, name: 'عنوان' })).toBeInTheDocument()
    expect(container.querySelectorAll('script:not([type="application/ld+json"])')).toHaveLength(0)
    expect(screen.getByText(/<script>alert\(1\)<\/script>/)).toBeInTheDocument()
    expect(container.querySelector('a[href^="javascript"]')).toBeNull()
    expect(screen.getByRole('link', { name: 'اچھا' })).toHaveAttribute('href', '/products')
    expect([...container.querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual(['https://p.supabase.co/storage/v1/a.jpg'])
    expect(container.querySelector('article')).toHaveAttribute('dir', 'rtl')
  })

  it('tells Google the title, picture, language and dates', async () => {
    answer(200, post({ cover_url: 'https://p.supabase.co/storage/v1/c.jpg' }))
    const m = await generateMetadata(params('palak'))
    expect(m).toMatchObject({ title: 'پالک کیسے رکھیں', alternates: { canonical: '/blog/palak' }, openGraph: { type: 'article', locale: 'ur_PK', publishedTime: '2026-12-20T08:00:00Z' } })
    expect(m.robots).toBeUndefined()
    const { container } = render(await ArticlePage(params('palak')))
    const ld = JSON.parse(container.querySelector('script')!.textContent!)
    expect(ld).toMatchObject({ '@type': 'BlogPosting', inLanguage: 'ur-PK', image: ['https://p.supabase.co/storage/v1/c.jpg'], mainEntityOfPage: 'https://www.freshbazar.pk/blog/palak' })
  })

  it('an offer that is over says so and leaves the search results', async () => {
    answer(200, post({ kind: 'offer', language: 'en', offer_ends_on: '2026-12-01', offer_ended: true }))
    expect((await generateMetadata(params('palak'))).robots).toEqual({ index: false, follow: true })
    render(await ArticlePage(params('palak')))
    expect(screen.getByRole('status')).toHaveTextContent('This offer has ended.')
  })

  it('a removed post is "not found"; an unreachable server is an error, not "not found"', async () => {
    answer(404)
    await expect(ArticlePage(params('gone'))).rejects.toThrow('NEXT_NOT_FOUND')
    await expect(ArticlePage(params('../admin'))).rejects.toThrow('NEXT_NOT_FOUND')
    answer(500)
    await expect(ArticlePage(params('palak'))).rejects.toThrow('could not be loaded')
  })
})

describe('server reads', () => {
  it('lists never throw', async () => {
    global.fetch = jest.fn(async () => { throw new Error('down') }) as unknown as typeof fetch
    expect(await readArticles(3)).toBeNull()
    expect(await readAllArticles()).toEqual([])
  })
  it('the sitemap walks every page and skips a broken address', async () => {
    global.fetch = jest.fn(async (url: string) => ({
      ok: true, status: 200,
      json: async () => ({ data: String(url).includes('page=1') ? [post({ slug: 'one' }), post({ slug: 'bad/slug' })] : [post({ slug: 'two' })], meta: { totalPages: 2 } }),
    })) as unknown as typeof fetch
    expect((await readAllArticles()).map((a) => a.slug)).toEqual(['one', 'two'])
  })
})
