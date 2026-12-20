// Structured data (JSON-LD) — what Google reads to show price, stock and
// stars under a search result. It must say only what the page shows.
import {
  breadcrumbLd,
  categoryItemListLd,
  organizationLd,
  productInStock,
  productLd,
  serializeLd,
  websiteLd,
} from '@/lib/seo/structuredData'
import { productPathKey } from '@/lib/seo/serverCatalog'
import { SITE_URL, absoluteUrl } from '@/lib/siteUrl'
import { productHref } from '@/lib/utils'

const aloo = {
  id: '7c0dae27-85fa-4453-95d0-2f275af5f140',
  slug: 'aloo',
  name_en: 'Aloo',
  name_ur: 'آلو',
  price: '120.00',
  unit_type: 'kg',
  stock_quantity: '25.000',
  category_name: 'Sabzi',
  category_slug: 'sabzi',
  description_en: 'Fresh <b>potatoes</b>',
  primary_image: 'https://cdn.test/aloo.jpg',
  images: ['https://cdn.test/aloo.jpg', 'https://cdn.test/aloo-2.jpg', '/uploads/local.jpg'],
}

describe('site address', () => {
  it('is the www address (the bare domain only redirects)', () => {
    expect(SITE_URL).toBe('https://www.freshbazar.pk')
    expect(absoluteUrl('/product/aloo')).toBe('https://www.freshbazar.pk/product/aloo')
    expect(absoluteUrl('/')).toBe('https://www.freshbazar.pk')
    expect(absoluteUrl('https://cdn.test/a.jpg')).toBe('https://cdn.test/a.jpg')
  })
})

describe('product address', () => {
  it('uses the slug; an old saved product without one falls back to its id', () => {
    expect(productHref({ id: 'p1', slug: 'aloo' })).toBe('/product/aloo')
    expect(productHref({ id: 'p1', slug: 'desi ghee' })).toBe('/product/desi%20ghee')
    expect(productHref({ id: 'p1' })).toBe('/product/p1')
    expect(productHref({ id: 'p1', slug: '  ' })).toBe('/product/p1')
    expect(productPathKey({ id: 'p1', slug: 'aloo' })).toBe('aloo')
    expect(productPathKey({ id: 'p1', slug: null })).toBe('p1')
  })
})

describe('productLd', () => {
  it('name, Urdu name, price in PKR per kg, stock, pictures', () => {
    const ld = productLd(aloo) as Record<string, any>
    expect(ld['@type']).toBe('Product')
    expect(ld.name).toBe('Aloo')
    expect(ld.alternateName).toBe('آلو')
    expect(ld.description).toBe('Fresh potatoes')
    expect(ld.image).toEqual(['https://cdn.test/aloo.jpg', 'https://cdn.test/aloo-2.jpg'])
    expect(ld.offers).toMatchObject({
      price: '120.00',
      priceCurrency: 'PKR',
      availability: 'https://schema.org/InStock',
      url: 'https://www.freshbazar.pk/product/aloo',
    })
    expect(ld.offers.priceSpecification).toMatchObject({ unitText: 'kg', referenceQuantity: { unitCode: 'KGM', value: 1 } })
  })

  it('an empty shelf is OutOfStock — never "in stock" for something that cannot be bought', () => {
    const ld = productLd({ ...aloo, stock_quantity: '0' }) as Record<string, any>
    expect(ld.offers.availability).toBe('https://schema.org/OutOfStock')
    // Quality B on the shelf keeps it buyable
    expect(productInStock({ ...aloo, stock_quantity: '0', price_b: '90', stock_quantity_b: '4' })).toBe(true)
    // …unless B is switched off for consumers
    expect(productInStock({ ...aloo, stock_quantity: '0', price_b: '90', stock_quantity_b: '4', consumer_enabled_b: false } as never)).toBe(false)
  })

  it('stars only when real customers rated it', () => {
    expect(productLd(aloo)).not.toHaveProperty('aggregateRating')
    expect(productLd({ ...aloo, rating_average: '0.00', review_count: 0 })).not.toHaveProperty('aggregateRating')
    const rated = productLd({ ...aloo, rating_average: '4.50', review_count: 12 }) as Record<string, any>
    expect(rated.aggregateRating).toMatchObject({ ratingValue: '4.5', reviewCount: 12 })
  })

  it('no price or no name → no Product markup at all', () => {
    expect(productLd({ ...aloo, price: '0' })).toBeNull()
    expect(productLd({ ...aloo, name_en: '' })).toBeNull()
  })

  it('a product with no description still gets an honest one', () => {
    const ld = productLd({ ...aloo, description_en: null }) as Record<string, any>
    expect(ld.description).toBe('Fresh Aloo delivered to your door by Fresh Bazar.')
  })
})

describe('lists', () => {
  it('breadcrumbs are absolute and numbered', () => {
    const ld = breadcrumbLd([{ name: 'Home', path: '/' }, { name: 'Sabzi', path: '/category/sabzi' }]) as Record<string, any>
    expect(ld.itemListElement).toEqual([
      { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://www.freshbazar.pk' },
      { '@type': 'ListItem', position: 2, name: 'Sabzi', item: 'https://www.freshbazar.pk/category/sabzi' },
    ])
  })

  it('a category lists its products by their slug addresses; an empty one has no list', () => {
    const ld = categoryItemListLd({ id: 'c1', name_en: 'Sabzi' }, [aloo, { id: 'p2', name_en: 'Pyaz' }]) as Record<string, any>
    expect(ld.numberOfItems).toBe(2)
    expect(ld.itemListElement[0].url).toBe('https://www.freshbazar.pk/product/aloo')
    expect(ld.itemListElement[1].url).toBe('https://www.freshbazar.pk/product/p2')
    expect(categoryItemListLd({ id: 'c1', name_en: 'Sabzi' }, [])).toBeNull()
  })
})

describe('site-wide', () => {
  it('the organisation and the site search box', () => {
    const org = organizationLd({ phone: '+923001112222' }) as Record<string, any>
    expect(org['@type']).toBe('OnlineStore')
    expect(org.url).toBe('https://www.freshbazar.pk')
    expect(org.contactPoint.telephone).toBe('+923001112222')
    expect(organizationLd()).not.toHaveProperty('contactPoint')
    const site = websiteLd() as Record<string, any>
    expect(site.potentialAction.target.urlTemplate).toBe('https://www.freshbazar.pk/search?q={search_term_string}')
  })

  it('data can never close the script tag it is printed in', () => {
    const out = serializeLd({ name: '</script><script>alert(1)</script>' })
    expect(out).not.toContain('</script>')
    expect(JSON.parse(out).name).toBe('</script><script>alert(1)</script>')
  })
})
