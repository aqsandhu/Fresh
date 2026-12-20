import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import JsonLd from '@/components/seo/JsonLd'
import { bilingualName, metaText, shareMetadata } from '@/lib/pageMetadata'
import { productPathKey, readProduct } from '@/lib/seo/serverCatalog'
import { breadcrumbLd, productLd } from '@/lib/seo/structuredData'
import ProductDetailClient from './ProductDetailClient'

type Params = { params: Promise<{ id: string }> }

// Each product page has its own title, description, share picture and
// canonical address. The address segment is the product's slug
// (/product/aloo); the older id form (/product/<uuid>) keeps working and
// names the slug address as canonical, so Google files both under one page.
export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { id } = await params
  const { data: p } = await readProduct(decodeURIComponent(id))
  if (!p?.name_en) return { title: 'Product' }

  const name = bilingualName(p.name_en, p.name_ur)
  const title = (p.meta_title || '').trim() || `${name} — Buy Online`
  const price = parseFloat(String(p.price ?? ''))
  const priceText = Number.isFinite(price) && price > 0 ? ` Rs. ${Math.round(price)}${p.unit_type ? `/${p.unit_type}` : ''}.` : ''
  const description = metaText(
    p.meta_description || p.short_description || p.description_en,
    `Buy fresh ${p.name_en}${p.category_name ? ` (${p.category_name})` : ''} online.${priceText} Delivered to your door by Fresh Bazar, cash on delivery.`
  )
  const path = `/product/${productPathKey(p)}`
  const image = p.primary_image && /^https?:\/\//.test(p.primary_image) ? { url: p.primary_image, alt: p.name_en } : null

  return {
    title,
    description,
    alternates: { canonical: path },
    ...shareMetadata(title, description, { path, image }),
  }
}

export default async function ProductPage({ params }: Params) {
  const { id } = await params
  const result = await readProduct(decodeURIComponent(id))

  // The API answered "no such product": the not-found page (marked noindex, and
  // a 404 status whenever the response has not started streaming yet), so search
  // engines drop the address instead of indexing an empty "Product not found"
  // page. When the API could not be reached at all the page still renders and
  // loads in the browser.
  if (result.state === 'missing') notFound()

  const p = result.data
  return (
    <>
      {p && (
        <JsonLd
          data={[
            productLd(p),
            breadcrumbLd([
              { name: 'Home', path: '/' },
              ...(p.category_slug && p.category_name
                ? [{ name: p.category_name, path: `/category/${encodeURIComponent(p.category_slug)}` }]
                : []),
              { name: p.name_en || 'Product', path: `/product/${productPathKey(p)}` },
            ]),
          ]}
        />
      )}
      <ProductDetailClient serverRow={p} />
    </>
  )
}
