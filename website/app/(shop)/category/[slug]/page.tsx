import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import JsonLd from '@/components/seo/JsonLd'
import { bilingualName, metaText, shareMetadata } from '@/lib/pageMetadata'
import { PRODUCTS_PAGE_SIZE } from '@/lib/api/pageSize'
import { readCategory, readCategoryProducts } from '@/lib/seo/serverCatalog'
import { breadcrumbLd, categoryItemListLd } from '@/lib/seo/structuredData'
import CategoryClient from './CategoryClient'

type Params = { params: Promise<{ slug: string }> }

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params
  const { data: c } = await readCategory(decodeURIComponent(slug))
  if (!c?.name_en) return { title: 'Category' }

  const name = bilingualName(c.name_en, c.name_ur)
  const title = (c.meta_title || '').trim() || `${name} — Order Online`
  const description = metaText(
    c.meta_description,
    `Fresh ${c.name_en} at today's prices, delivered to your door. Order ${c.name_en} online from Fresh Bazar — cash on delivery.`
  )
  const path = `/category/${encodeURIComponent(String(c.slug || slug))}`
  const image = c.image_url && /^https?:\/\//.test(c.image_url) ? { url: c.image_url, alt: c.name_en } : null

  return {
    title,
    description,
    alternates: { canonical: path },
    ...shareMetadata(title, description, { path, image }),
  }
}

export default async function CategoryPage({ params }: Params) {
  const { slug } = await params
  const result = await readCategory(decodeURIComponent(slug))

  // A category the API does not know gets the not-found page (noindex), not an
  // empty page search engines would index. An unreachable API still renders.
  if (result.state === 'missing') notFound()

  const category = result.data
  const products = category?.id ? await readCategoryProducts(category.id, PRODUCTS_PAGE_SIZE) : null
  const rows = Array.isArray(products?.data) ? products.data : []
  const path = `/category/${encodeURIComponent(String(category?.slug || slug))}`

  return (
    <>
      {category && (
        <JsonLd
          data={[
            breadcrumbLd([
              { name: 'Home', path: '/' },
              { name: category.name_en || 'Category', path },
            ]),
            categoryItemListLd(category, rows),
          ]}
        />
      )}
      <CategoryClient
        server={category && products?.state === 'ok' ? { category, products: rows, meta: products.meta } : null}
      />
    </>
  )
}
