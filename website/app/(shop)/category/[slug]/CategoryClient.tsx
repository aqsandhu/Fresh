'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { m } from 'framer-motion'
import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import Button from '@/components/ui/Button'
import {
  DEFAULT_LISTING_FILTERS,
  ListingEmptyState,
  ListingFilters,
  ProductListingFilters,
  ProductListingGrid,
  hasActiveFilters,
  listingQueryParams,
} from '@/components/shop/ProductListing'
import { categoriesApi, productsApi, nextProductPage, PRODUCTS_PAGE_SIZE } from '@/lib/api'
import { mapBackendCategory, mapBackendProduct } from '@/lib/api/shared'
import type { ApiCategoryRow, ApiProductRow } from '@freshbazar/shared-types'
import { Category, Product } from '@/types'

/** What the server read while building the HTML (default city): the category and its first products. */
export interface CategoryServerData {
  category: ApiCategoryRow
  products: ApiProductRow[]
  meta?: { page?: number; limit?: number; total?: number; totalPages?: number }
}

/**
 * The category page. `server` is what search engines and link previews see and
 * what the customer sees for the first moment; the browser then loads the
 * category for the customer's own city, exactly as before.
 */
export default function CategoryClient({ server }: { server?: CategoryServerData | null }) {
  const params = useParams()
  const slug = params.slug as string

  const [filters, setFilters] = useState<ListingFilters>(DEFAULT_LISTING_FILTERS)

  const seed = useMemo(() => {
    if (!server?.category) return null
    const category: Category & { subcategories?: Category[] } = mapBackendCategory(server.category)
    if (server.category.subcategories) category.subcategories = server.category.subcategories.map(mapBackendCategory)
    return {
      category,
      firstPage: { products: (server.products || []).map(mapBackendProduct), meta: server.meta || {} },
    }
  }, [server])

  // Fetch category info by slug
  const {
    data: category,
    isLoading: categoryLoading,
    isPending: categoryPending,
    error: categoryError,
  } = useQuery({
    queryKey: ['category', slug],
    queryFn: () => categoriesApi.getBySlug(slug),
    retry: false,
    placeholderData: seed?.category,
  })

  // The server's first page stands in only for the list it really is: the same
  // category, default order, no filters.
  const filtersAreDefault =
    filters.sortBy === DEFAULT_LISTING_FILTERS.sortBy && !hasActiveFilters(filters)
  const seedPages =
    seed && category?.id === seed.category.id && filtersAreDefault
      ? { pages: [seed.firstPage], pageParams: [1] }
      : undefined

  // Fetch products for this category from the database
  // Backend caps a page at 100 — page through with "Load more" so large
  // categories are never silently truncated.
  const {
    data: productsData,
    isLoading: productsLoading,
    isPlaceholderData: productsFromServer,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: [
      'category-products',
      category?.id,
      filters.sortBy,
      filters.minPrice,
      filters.maxPrice,
      filters.inStockOnly,
    ],
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      productsApi.getAll({
        category: category!.id,
        page: pageParam,
        limit: PRODUCTS_PAGE_SIZE,
        ...listingQueryParams(filters),
      }),
    getNextPageParam: (lastPage) => nextProductPage(lastPage.meta),
    enabled: !!category?.id,
    placeholderData: seedPages,
  })

  const products: Product[] = productsData?.pages.flatMap((p) => p.products) ?? []
  const totalProducts = Number(productsData?.pages[0]?.meta?.total) || products.length
  // While the category itself is still resolving, the products query is
  // disabled (TanStack v5 reports isLoading=false then) — treat that as loading
  // so the page never flashes "Showing 0 products / No products yet".
  const isLoading = categoryLoading || (!!category?.id && productsLoading)
  // 404 from /categories/:slug → error. (isPending, not isLoading: a paused
  // offline query must not be mistaken for a missing category.)
  const notFound = !!categoryError || (!categoryPending && !category)

  const browseAll = (
    <Link href="/products">
      <Button variant="outline">Browse all products</Button>
    </Link>
  )

  return (
    <div className="min-h-screen bg-gray-50 py-8">
      <div className="container mx-auto px-4">
        {/* Header */}
        <m.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="mb-8"
        >
          <h1 className="text-3xl md:text-4xl font-bold text-gray-900 mb-2">
            {category?.name || (categoryLoading ? '…' : notFound ? 'Category not found' : slug)}
          </h1>
          {category?.nameUrdu && (
            <p className="text-lg text-gray-600 font-urdu" dir="rtl">
              {category.nameUrdu}
            </p>
          )}
        </m.div>

        {notFound ? (
          <ListingEmptyState
            title="This category is not available"
            message="It may have been renamed or removed. You can still browse everything we have."
            action={browseAll}
          />
        ) : (
          <>
            <ProductListingFilters value={filters} onChange={setFilters} />

            {/* Results Count */}
            <p className="text-sm text-gray-500 mb-4">
              {isLoading ? 'Loading...' : `Showing ${products.length} of ${totalProducts} products`}
            </p>

            <ProductListingGrid
              products={products}
              total={totalProducts}
              isLoading={isLoading}
              hasNextPage={!!hasNextPage}
              isFetchingNextPage={isFetchingNextPage}
              pending={productsFromServer}
              onLoadMore={() => fetchNextPage()}
              empty={
                hasActiveFilters(filters) ? (
                  <ListingEmptyState
                    title="No products match these filters"
                    message="Try a different price range or clear the filters."
                    action={
                      <Button variant="outline" onClick={() => setFilters(DEFAULT_LISTING_FILTERS)}>
                        Clear All Filters
                      </Button>
                    }
                  />
                ) : (
                  <ListingEmptyState
                    title={`No products in ${category?.name || 'this category'} yet`}
                    message="New stock is added regularly — please check back soon."
                    action={browseAll}
                  />
                )
              }
            />
          </>
        )}
      </div>
    </div>
  )
}
