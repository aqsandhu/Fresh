import type { Metadata } from 'next'
import JsonLd from '@/components/seo/JsonLd'
import { ARTICLES_PAGE_SIZE } from '@/lib/api/articles'
import { staticMetadata } from '@/lib/pageMetadata'
import { readArticles } from '@/lib/seo/serverArticles'
import { breadcrumbLd } from '@/lib/seo/structuredData'
import BlogClient from './BlogClient'

export const revalidate = 60

export const metadata: Metadata = staticMetadata(
  'Info, offers and blog — معلومات اور بلاگ',
  'News, offers and tips about fresh vegetables, fruit and home delivery from Fresh Bazar. فریش بازار کی معلومات، آفر اور بلاگ۔',
  { path: '/blog' }
)

// The default city's newest posts are in the server's HTML; the browser then
// loads the ones of the customer's own city.
export default async function BlogPage() {
  const server = await readArticles(ARTICLES_PAGE_SIZE)
  return (
    <>
      <JsonLd data={breadcrumbLd([{ name: 'Home', path: '/' }, { name: 'Info & Blog', path: '/blog' }])} />
      <BlogClient server={server} />
    </>
  )
}
