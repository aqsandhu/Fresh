'use client'

import { useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { ARTICLE_KIND_LABELS, type ArticleKind } from '@freshbazar/shared-types'
import ArticleCard from '@/components/articles/ArticleCard'
import Button from '@/components/ui/Button'
import { useCityContext } from '@/context/CityContext'
import { ARTICLES_PAGE_SIZE, articlesApi } from '@/lib/api'
import type { ArticlesServerData } from '@/lib/seo/serverArticles'

const TABS: { kind: ArticleKind | 'all'; en: string; ur: string }[] = [
  { kind: 'all', en: 'All', ur: 'سب' },
  { kind: 'offer', ...ARTICLE_KIND_LABELS.offer },
  { kind: 'info', ...ARTICLE_KIND_LABELS.info },
  { kind: 'blog', ...ARTICLE_KIND_LABELS.blog },
]

export default function BlogClient({ server }: { server: ArticlesServerData | null }) {
  const { selectedCityId } = useCityContext()
  const [kind, setKind] = useState<ArticleKind | 'all'>('all')

  // The server's list stands in only for what it is: the default city, every kind.
  const seed = server && kind === 'all' && (!selectedCityId || selectedCityId === server.cityId)
    ? { items: server.items, page: 1, total: server.total, totalPages: Math.ceil(server.total / ARTICLES_PAGE_SIZE) || 1 }
    : undefined
  const { data, isError, isFetching, isFetchingNextPage, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: ['articles', selectedCityId, kind],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => articlesApi.list({ page: pageParam, ...(kind === 'all' ? {} : { kind }) }),
    getNextPageParam: (last) => (last.page < last.totalPages ? last.page + 1 : undefined),
    enabled: !!selectedCityId,
    placeholderData: seed ? { pages: [seed], pageParams: [1] } : undefined,
  })
  const pages = data?.pages ?? (seed ? [seed] : [])
  const items = pages.flatMap((p) => p.items)

  return (
    <div className="container mx-auto px-4 py-8 md:py-12">
      <header className="mb-6 text-center">
        <h1 className="text-3xl font-bold text-gray-900">Info &amp; Blog</h1>
        <p className="mt-2 font-urdu text-xl font-bold text-gray-500" dir="rtl" lang="ur">معلومات، آفر اور بلاگ</p>
      </header>

      <div className="mb-8 flex flex-wrap justify-center gap-2" role="group" aria-label="Show">
        {TABS.map((t) => (
          <button
            key={t.kind}
            type="button"
            aria-pressed={kind === t.kind}
            onClick={() => setKind(t.kind)}
            className={`min-h-[44px] rounded-full px-5 text-sm font-semibold transition-colors ${
              kind === t.kind ? 'bg-primary-700 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
            }`}
          >
            {t.en} · <span lang="ur" className="font-urdu">{t.ur}</span>
          </button>
        ))}
      </div>

      {items.length > 0 ? (
        <>
          <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((a) => <li key={a.id}><ArticleCard article={a} /></li>)}
          </ul>
          {hasNextPage && (
            <div className="mt-8 text-center">
              <Button onClick={() => fetchNextPage()} disabled={isFetchingNextPage}>{isFetchingNextPage ? 'Loading…' : 'Load more'}</Button>
            </div>
          )}
        </>
      ) : isError ? (
        <div role="alert" className="py-16 text-center text-gray-600">
          <p className="mb-4">This could not be loaded. Check your internet and try again.</p>
          <Button onClick={() => refetch()}>Try again</Button>
        </div>
      ) : isFetching || !data ? (
        <div className="flex justify-center py-16" role="status" aria-label="Loading"><Loader2 className="h-8 w-8 animate-spin text-primary-600" /></div>
      ) : (
        <div className="py-16 text-center text-gray-500">
          <p>Nothing here yet.</p>
          <p className="mt-2 font-urdu leading-loose" dir="rtl" lang="ur">ابھی یہاں کچھ نہیں ہے۔</p>
        </div>
      )}
    </div>
  )
}
