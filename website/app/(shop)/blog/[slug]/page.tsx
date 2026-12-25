import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { articleDate, type ApiArticle } from '@freshbazar/shared-types'
import ArticleBody, { isStoredPicture } from '@/components/articles/ArticleBody'
import { KindBadge } from '@/components/articles/ArticleCard'
import JsonLd from '@/components/seo/JsonLd'
import WhatsAppIcon from '@/components/ui/WhatsAppIcon'
import { metaText, shareMetadata } from '@/lib/pageMetadata'
import { readArticle } from '@/lib/seo/serverArticles'
import { articleLd, breadcrumbLd } from '@/lib/seo/structuredData'
import { absoluteUrl } from '@/lib/siteUrl'

type Params = { params: Promise<{ slug: string }> }

// Each post is built once, kept, and checked again at most once a minute — a
// visit does not run the server, and a post taken down really answers 404.
export const revalidate = 60
export async function generateStaticParams() {
  return []
}

async function load(params: Params['params']): Promise<ApiArticle> {
  const { slug } = await params
  const result = await readArticle(slug)
  if (result.state === 'missing') notFound()
  // Could not ask: an error keeps the copy already built (or shows "try
  // again") instead of telling Google that the page is gone.
  if (!result.data) throw new Error('The post could not be loaded')
  return result.data
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const a = await load(params)
  const description = metaText(a.excerpt, a.title)
  const path = `/blog/${a.slug}`
  const image = isStoredPicture(a.cover_url) ? { url: a.cover_url, alt: a.title } : null
  const share = shareMetadata(a.title, description, { path, image, type: 'article' })
  return {
    title: a.title,
    description,
    alternates: { canonical: path },
    ...share,
    openGraph: { ...share.openGraph, type: 'article', locale: a.language === 'ur' ? 'ur_PK' : 'en_PK', publishedTime: a.published_at, modifiedTime: a.updated_at },
    // An offer that is over still opens from an old link, but leaves the search results.
    ...(a.offer_ended ? { robots: { index: false, follow: true } } : {}),
  }
}

const TEXT = {
  ur: {
    all: 'تمام معلومات اور بلاگ', only: 'صرف', shop: 'خریداری کریں', share: 'واٹس ایپ پر بھیجیں',
    ended: 'یہ آفر ختم ہو چکی ہے۔', until: 'آخری دن:', updated: 'آخری تبدیلی:',
  },
  en: {
    all: 'All info and blog posts', only: 'Only in', shop: 'Shop now', share: 'Share on WhatsApp',
    ended: 'This offer has ended.', until: 'Last day:', updated: 'Updated:',
  },
} as const

export default async function ArticlePage({ params }: Params) {
  const a = await load(params)
  const urdu = a.language === 'ur'
  const t = TEXT[a.language]
  const published = articleDate(a.published_at, a.language)
  const updated = articleDate(a.updated_at, a.language)
  const shareText = `${a.title}\n${absoluteUrl(`/blog/${a.slug}`)}`

  return (
    <>
      <JsonLd
        data={[
          articleLd(a),
          breadcrumbLd([{ name: 'Home', path: '/' }, { name: 'Info & Blog', path: '/blog' }, { name: a.title, path: `/blog/${a.slug}` }]),
        ]}
      />
      <article lang={a.language} dir={urdu ? 'rtl' : 'ltr'} className={`container mx-auto max-w-3xl px-4 py-8 md:py-12 ${urdu ? 'font-urdu' : ''}`}>
        <Link href="/blog" className="text-sm font-semibold text-primary-700 hover:underline">{t.all}</Link>

        <header className="mb-6 mt-4">
          <div className="flex flex-wrap items-center gap-3 text-sm text-gray-500">
            <KindBadge kind={a.kind} language={a.language} />
            <time dateTime={a.published_at}>{published}</time>
            {updated !== published && <span>{t.updated} <time dateTime={a.updated_at}>{updated}</time></span>}
            {a.city_name && <span>{t.only} <bdi>{a.city_name}</bdi></span>}
          </div>
          <h1 className={`mt-3 text-3xl font-bold text-gray-900 md:text-4xl ${urdu ? 'leading-[2]' : 'leading-tight'}`}>{a.title}</h1>
          {a.kind === 'offer' && (a.offer_ended || a.offer_ends_on) && (
            <p role={a.offer_ended ? 'status' : undefined} className={`mt-4 rounded-xl px-4 py-3 font-semibold ${a.offer_ended ? 'bg-gray-100 text-gray-700' : 'bg-amber-100 text-amber-900'}`}>
              {a.offer_ended ? t.ended : `${t.until} ${articleDate(a.offer_ends_on, a.language)}`}
            </p>
          )}
        </header>

        {isStoredPicture(a.cover_url) && (
          <Image src={a.cover_url} alt="" width={1200} height={675} priority sizes="(max-width: 768px) 100vw, 768px" className="mb-8 h-auto w-full rounded-2xl" />
        )}

        <div className={`text-lg text-gray-800 ${urdu ? 'leading-[2.4]' : 'leading-relaxed'}`}>
          <ArticleBody body={a.body} />
        </div>

        <footer className="mt-10 flex flex-wrap gap-3 border-t border-gray-100 pt-6">
          <Link href="/products" className="inline-flex min-h-[44px] items-center rounded-xl bg-primary-700 px-6 font-semibold text-white hover:bg-primary-800">{t.shop}</Link>
          <a
            href={`https://wa.me/?text=${encodeURIComponent(shareText)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-gray-300 px-6 font-semibold text-gray-800 hover:bg-gray-50"
          >
            <WhatsAppIcon className="h-5 w-5" />
            {t.share}
          </a>
        </footer>
      </article>
    </>
  )
}
