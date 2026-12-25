'use client'

import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { useCityContext } from '@/context/CityContext'
import { articlesApi } from '@/lib/api'
import type { ArticlesServerData } from '@/lib/seo/serverArticles'
import ArticleCard from './ArticleCard'

/** Home page strip with the newest posts. Nothing is drawn until the office has published one. */
export default function LatestArticlesSection({ server }: { server: ArticlesServerData | null }) {
  const { selectedCityId } = useCityContext()
  const seed = server && (!selectedCityId || selectedCityId === server.cityId) ? server.items : undefined
  const { data } = useQuery({
    queryKey: ['articles-latest', selectedCityId],
    queryFn: async () => (await articlesApi.list({ limit: 3 })).items,
    enabled: !!selectedCityId,
    staleTime: 5 * 60 * 1000,
    placeholderData: seed,
  })
  const items = data ?? seed ?? []
  if (items.length === 0) return null

  return (
    <section className="bg-white py-10 md:py-14">
      <div className="container mx-auto px-4">
        <div className="mb-6 flex items-end justify-between gap-4">
          <div>
            <h2 className="text-[26px] font-bold text-gray-900 md:text-3xl">Info &amp; Blog</h2>
            <p className="mt-1 font-urdu text-lg font-bold text-gray-500" dir="rtl" lang="ur">معلومات، آفر اور بلاگ</p>
          </div>
          <Link href="/blog" className="shrink-0 font-semibold text-primary-700 hover:underline">See all</Link>
        </div>
        <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {items.slice(0, 3).map((a) => <li key={a.id}><ArticleCard article={a} /></li>)}
        </ul>
      </div>
    </section>
  )
}
